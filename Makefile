# Explicit widget destinations select only those widgets for installation.
INSTALL_TARGETS := $(if $(DEST),install-applet) $(if $(DESKLET_DEST),install-desklet)
LOCALEDIR = $(HOME)/.local/share/locale
DEST = $(HOME)/.local/share/cinnamon/applets/apcshow@AlexObukhoff
DESKLET_DEST = $(HOME)/.local/share/cinnamon/desklets/apcshow-desklet@AlexObukhoff

.PHONY: build install install-applet install-desklet control watchdog check
build:
	cargo build --locked --release

target/apcshow@AlexObukhoff.mo: po/ru.po
	mkdir -p target
	msgfmt -c $< -o $@

install: $(or $(strip $(INSTALL_TARGETS)),install-applet install-desklet)

install-applet: DEST_DIR = $(DESTDIR)$(DEST)
install-applet: UUID = apcshow@AlexObukhoff
install-applet: FILES = applet/applet.js applet/metadata.json applet/settings-schema.json
install-desklet: DEST_DIR = $(DESTDIR)$(DESKLET_DEST)
install-desklet: UUID = apcshow-desklet@AlexObukhoff
install-desklet: FILES = desklet/*

install-applet install-desklet: build target/apcshow@AlexObukhoff.mo
	install -d "$(DEST_DIR)/po"
	install -m 644 po/ru.po "$(DEST_DIR)/po/"
	install -D -m 644 target/apcshow@AlexObukhoff.mo "$(DESTDIR)$(LOCALEDIR)/ru/LC_MESSAGES/$(UUID).mo"
	install -m 644 LICENSE applet/dashboard.js applet/stylesheet.css applet/ru.json $(FILES) "$(DEST_DIR)/"
	install -m 755 target/release/apcshow "$(DEST_DIR)/"

control: build
	sudo install -D -o root -g root -m 755 target/release/apcshow /usr/local/libexec/apcshow

watchdog:
	sudo install -D -o root -g root -m 755 systemd/apcshow-watchdog /usr/local/libexec/apcshow-watchdog
	sudo install -o root -g root -m 644 systemd/apcshow-watchdog.service systemd/apcshow-watchdog.timer /etc/systemd/system/
	sudo systemctl daemon-reload
	sudo systemctl enable --now apcshow-watchdog.timer

check: target/apcshow@AlexObukhoff.mo
	cargo test --locked
	bash -n enable-modbus.sh
	bash tests/modbus.sh
	bash tests/watchdog.sh
	node --check applet/applet.js
	node --check applet/dashboard.js
	node --check desklet/desklet.js
	cjs tests/hover.js
	cjs tests/notifications.js
