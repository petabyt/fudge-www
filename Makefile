push:
	npx wrangler pages deploy ./dist --project-name=fudge-www

clean:
	rm -rf dist dist-cli dist-test

copy:
	rm -rf libpak
	cp -r ~/Documents/fantasyfudge/libpak libpak
	rm -rf libpak/build
	cp -r ~/Documents/fantasyfudge/modules/nothing-buds nothing-buds
	cp -r ~/Documents/fantasyfudge/modules/dummy dummy
