.PHONY: up down logs build test test-go test-web lint ci migrate-status migrate-dry-run migrate-up backup restore verify-backup schema-diff release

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

migrate-status:
	npx tsx server/cli/migrate.ts status

migrate-dry-run:
	npx tsx server/cli/migrate.ts dry-run

migrate-up:
	npx tsx server/cli/migrate.ts up

backup:
	npx tsx server/cli/backup-cli.ts backup

verify-backup:
	npx tsx server/cli/backup-cli.ts verify "$(BACKUP)"

restore:
	npx tsx server/cli/backup-cli.ts restore "$(BACKUP)" --dry-run

schema-diff:
	npx tsx scripts/schema-diff.ts --from "$(FROM)" --to "$(TO)" --version "$(VERSION)"

release:
	npx tsx scripts/release.ts --version "$(VERSION)"

