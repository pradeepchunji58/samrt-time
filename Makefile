.PHONY: up down logs build test test-go test-web lint ci

up:
	docker compose up --build -d

down:
	docker compose down -v

logs:
	docker compose logs -f

build:
	npm run build
	go build ./...

test-go:
	go test -race -v ./...

test-web:
	npm run lint
	npm run build

test: test-go test-web

lint:
	go vet ./...
	npm run lint

ci:
	./scripts/ci.sh
