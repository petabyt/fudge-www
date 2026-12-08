LIGHTPANDA ?= $(shell command -v lightpanda 2>/dev/null || echo /root/.local/bin/lightpanda)

.PHONY: push dev cli clean dummy check smoke

push:
	npm run build
	npx wrangler pages deploy ./dist --project-name=fudge-www

dev:
	npm run dev

cli:
	npm run cli -- --all

clean:
	rm -rf dist dist-cli dist-test

# rebuild the earbuds prototype module and install it (needs dummy/ and the
# container toolchain mount - not available in a fresh clone)
dummy:
	cmake --build dummy/build-wasm
	cp dummy/build-wasm/dummy modules/dummy.wasm

# typecheck (web + node), tests, dead-code scan
check:
	npm run typecheck
	npm run typecheck:node
	npm test
	npm run lint:knip

# build + serve dist + headless lightpanda assertions (see tools/smoke.mjs)
smoke:
	npm run build
	node tools/smoke.mjs
