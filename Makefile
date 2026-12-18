DEST = $(HOME)/.local/share/cinnamon/applets/apcshow@local

.PHONY: build install control check
build:
	cargo build --locked --release

install: build
	install -d "$(DEST)"
	install -m 644 applet/* "$(DEST)/"
	install -m 755 target/release/apcshow "$(DEST)/"

control: build
	sudo install -D -o root -g root -m 755 target/release/apcshow /usr/local/libexec/apcshow

check:
	cargo test --locked
	bash -n enable-modbus.sh
	node --check applet/applet.js
	cjs tests/hover.js
