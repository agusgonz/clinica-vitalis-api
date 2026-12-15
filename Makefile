.PHONY: help setup up up-db down logs seed seed-demo test test-coverage lint format format-check

help: ## Show available commands
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

setup: ## Copy .env.example to .env and install dependencies
	@[ -f .env ] || cp .env.example .env
	npm install

up: ## Start full stack (API + MongoDB) via Docker Compose
	docker compose up -d --build

up-db: ## Start only MongoDB container for local Node.js development
	docker compose up -d mongodb

down: ## Stop and remove containers
	docker compose down

logs: ## Follow API container logs
	docker compose logs -f api

seed: ## Provision initial admin user (local Node)
	npm run seed

seed-demo: ## Populate full demo clinical dataset inside running API container
	docker compose exec api npm run seed:demo

test: ## Run full Jest test suite
	npm test

test-coverage: ## Run tests and enforce >= 80% coverage thresholds
	npm run test:coverage

lint: ## Run ESLint checks
	npm run lint

format: ## Format codebase with Prettier
	npm run format

format-check: ## Verify code formatting without modifying files
	npm run format:check
