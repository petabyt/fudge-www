push:
	npm run build
	npx wrangler pages deploy ./dist --project-name=fudge-www

dev:
	npm run dev

cli:
	npm run cli -- --all

clean:
	rm -rf dist dist-cli dist-test

env:
	docker run --rm -it \
	-v "`pwd`:/workspace" \
	-w /workspace \
	-v "$$HOME/.config/opencode:/root/.config/opencode" \
	-v "$$HOME/.local/share/opencode:/root/.local/share/opencode" \
	-v "$$HOME/Documents/fantasyfudge/libpak:/libpak" \
	-v "$$HOME/Documents/fantasyfudge/modules/dummy:/dummy" \
	-v "$$HOME/Documents/fantasyfudge/modules/libfurble:/libfurble" \
	-v "$$HOME/Documents/fantasyfudge/modules/ptp2:/ptp2" \
	-v "$$HOME/Documents/vcam:/vcam" \
	opencode

copy:
	rm -rf libpak
	cp -r ~/Documents/fantasyfudge/libpak libpak
	rm -rf libpak/build
	cp -r ~/Documents/fantasyfudge/modules/nothing-buds nothing-buds
	cp -r ~/Documents/fantasyfudge/modules/dummy dummy
	cp -r ~/Documents/fantasyfudge/modules/libfurble libfurble
