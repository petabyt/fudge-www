push:
	npx wrangler pages deploy ./dist --project-name=fudge-www

clean:
	rm -rf dist dist-cli

copy:
	rm -rf libpak
	cp -r ~/Documents/fantasyfudge/libpak libpak
	rm -rf libpak/build
	cp -r ~/Documents/fantasyfudge/modules/nothing-buds nothing-buds
