LOCALEDIR = $(HOME)/.local/share/locale
DEST = $(HOME)/.local/share/cinnamon/applets/apcshow@local

.PHONY: build install control check
build:
	cargo build --locked --release

target/apcshow@local.mo: po/ru.po
	mkdir -p target
	msgfmt -c $< -o $@

install: build target/apcshow@local.mo
	install -d "$(DEST)/po"
	install -m 644 po/ru.po "$(DEST)/po/"
	install -D -m 644 target/apcshow@local.mo "$(LOCALEDIR)/ru/LC_MESSAGES/apcshow@local.mo"
	install -m 644 LICENSE applet/* "$(DEST)/"
	install -m 755 target/release/apcshow "$(DEST)/"

control: build
	sudo install -D -o root -g root -m 755 target/release/apcshow /usr/local/libexec/apcshow

check: target/apcshow@local.mo
	cargo test --locked
	bash -n enable-modbus.sh
	bash tests/modbus.sh
	node --check applet/applet.js
	cjs tests/hover.js
	cjs tests/notifications.js
