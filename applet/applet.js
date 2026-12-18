const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const {Dashboard} = require('./dashboard');

class ApcShow extends Applet.TextIconApplet {
    constructor(metadata, orientation, height, id) {
        super(orientation, height, id);
        this.set_show_label_in_vertical_panels(false);
        this.manager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.manager.addMenu(this.menu);
        this.dashboard = new Dashboard(this, metadata, id, false);
        this.menu.addActor(this.dashboard.card);
    }

    on_applet_clicked() {
        this.dashboard.dismissNotice();
        if (!this.menu.isOpen) this.dashboard.render();
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        this.dashboard.destroy();
        this.menu.destroy();
    }
}

function main(metadata, orientation, height, id) {
    return new ApcShow(metadata, orientation, height, id);
}
