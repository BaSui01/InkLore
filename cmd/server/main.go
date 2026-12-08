package main

import (
	"context"
	"crypto/tls"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"InkLore/internal/app"
)

func main() {
	if err := run(); err != nil {
		log.Fatalf("InkLore 启动失败: %v", err)
	}
}

func run() error {
	application, err := app.New()
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := application.Close(); closeErr != nil {
			log.Printf("释放资源失败: %v", closeErr)
		}
	}()

	address := application.Address()
	timeouts := application.ServerTimeouts()
	// WriteTimeout 有意留空：章节生成使用 SSE 长连接，设置写超时会在流式中途切断响应。
	server := &http.Server{
		Addr:              address,
		Handler:           application.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       timeouts.Read,
		IdleTimeout:       timeouts.Idle,
	}

	serveErr := make(chan error, 2)
	certFile := os.Getenv("TLS_CERT_FILE")
	keyFile := os.Getenv("TLS_KEY_FILE")
	tlsAddr := os.Getenv("TLS_ADDR")
	var tlsServer *http.Server

	if certFile != "" && keyFile != "" {
		tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12}
		if tlsAddr != "" {
			// Run HTTP on address and HTTPS on tlsAddr concurrently.
			go func() {
				log.Printf("InkLore HTTP listening on %s (env=%s)", address, application.Config().App.Env)
				if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
					serveErr <- err
				}
			}()
			tlsServer = &http.Server{
				Addr:              tlsAddr,
				Handler:           application.Handler(),
				ReadHeaderTimeout: 5 * time.Second,
				ReadTimeout:       timeouts.Read,
				IdleTimeout:       timeouts.Idle,
				TLSConfig:         tlsCfg,
			}
			go func() {
				log.Printf("InkLore HTTPS listening on %s (env=%s)", tlsAddr, application.Config().App.Env)
				if err := tlsServer.ListenAndServeTLS(certFile, keyFile); err != nil && !errors.Is(err, http.ErrServerClosed) {
					serveErr <- err
				}
			}()
		} else {
			server.TLSConfig = tlsCfg
			go func() {
				log.Printf("InkLore HTTPS listening on %s (env=%s)", address, application.Config().App.Env)
				if err := server.ListenAndServeTLS(certFile, keyFile); err != nil && !errors.Is(err, http.ErrServerClosed) {
					serveErr <- err
				}
			}()
		}
	} else {
		go func() {
			log.Printf("InkLore HTTP listening on %s (env=%s)", address, application.Config().App.Env)
			if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				serveErr <- err
			}
		}()
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM, os.Interrupt)

	select {
	case err := <-serveErr:
		return err
	case sig := <-stop:
		log.Printf("received signal: %v, initiating graceful shutdown...", sig)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		log.Printf("http shutdown failed: %v", err)
	}
	if tlsServer != nil {
		if err := tlsServer.Shutdown(ctx); err != nil {
			log.Printf("https shutdown failed: %v", err)
		}
	}
	log.Println("server cleanly shut down")
	return nil
}
