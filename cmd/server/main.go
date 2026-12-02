package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/app"
	"smart-attendance/internal/platform/config"
	"smart-attendance/internal/platform/security"
)

func main() {
	logger := security.NewRedactingLogger()
	cfg := config.LoadFromEnv()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	var (
		mongoClient *mongo.Client
		mongoDB     *mongo.Database
	)
	if cfg.MongoURI != "" {
		connectCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		client, err := mongo.Connect(connectCtx, options.Client().ApplyURI(cfg.MongoURI))
		if err != nil {
			logger.Error("mongodb_connect_failed", slog.String("error", err.Error()))
			os.Exit(1)
		}
		if err := client.Ping(connectCtx, nil); err != nil {
			logger.Error("mongodb_ping_failed", slog.String("error", err.Error()))
			os.Exit(1)
		}
		mongoClient = client
		mongoDB = client.Database(cfg.MongoDB)
		defer func() { _ = client.Disconnect(context.Background()) }()
	}

	application, err := app.Build(ctx, app.Config{
		DBAdapter:          cfg.DBAdapter,
		DataEncryptionKey:  cfg.DataEncryptionKey,
		SearchHashKey:      cfg.SearchHashKey,
		CookieSecure:       cfg.CookieSecure,
		StaticDir:          cfg.StaticDir,
		FileStorageDir:     cfg.FileStorageDir,
		SessionIdleTTL:     cfg.SessionIdleTTL,
		SessionAbsoluteTTL: cfg.SessionAbsoluteTTL,
		MongoClient:        mongoClient,
		MongoDB:            mongoDB,
		SetupToken:         cfg.SetupToken,
		ServerConfigFile:   cfg.ServerConfigFile,
		EnableSetupWizard:  cfg.EnableSetupWizard,
	}, logger)
	if err != nil {
		logger.Error("app_build_failed", slog.String("error", err.Error()))
		os.Exit(1)
	}
	if application.SetupToken != "" {
		fmt.Printf("\n=== SMART ATTENDANCE ONE-TIME SETUP TOKEN ===\n%s\n============================================\n\n", application.SetupToken)
	}

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           application.Router,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		logger.Info("server_listening", slog.String("addr", srv.Addr), slog.String("env", cfg.AppEnv))
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			logger.Error("server_error", slog.String("error", err.Error()))
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	logger.Info("server_shutting_down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}
