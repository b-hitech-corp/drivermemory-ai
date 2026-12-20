.PHONY: setup test console-test check hooks infra-build
setup:
	python -m pip install -e '.[dev,aws]'
	python -m pip install pre-commit
test:
	python -m pytest -q
console-test:
	node --check app/app.js
	node --test app/tests/*.test.cjs
check: test console-test
hooks:
	python -m pre_commit install
infra-build:
	cd infra && npm ci && npm run build
