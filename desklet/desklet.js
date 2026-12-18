const Desklet = imports.ui.desklet;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const {Dashboard} = require('./dashboard');

class ApcDesklet extends Desklet.Desklet {
    constructor(metadata, id) {
        super(metadata, id);
        this.setHeader(metadata.name);
        this.dashboard = new Dashboard(this, metadata, id, true);
        this.setContent(this.dashboard.card);
        this.actor.connect('notify::allocation', () => {
            if (!this.dashboard.expanded || this.fitIdle) return;
            this.fitIdle = Mainloop.idle_add(() => {
                this.fitIdle = 0;
                this.fitToMonitor();
                return false;
            });
        });
    }

    fitToMonitor() {
        const actor = this.actor;
        if (!this.dashboard.expanded || actor.get_parent() !== global.desklet_container) return;
        const index = Main.layoutManager.findMonitorIndexForActor(actor);
        const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(index);
        const x = Math.max(area.x, Math.min(actor.x, area.x + area.width - actor.width));
        const y = Math.max(area.y, Math.min(actor.y, area.y + area.height - actor.height));
        if (x !== actor.x || y !== actor.y) actor.set_position(x, y);
    }

    on_desklet_removed() {
        if (this.fitIdle) Mainloop.source_remove(this.fitIdle);
        this.dashboard.destroy();
    }
}

function main(metadata, id) {
    return new ApcDesklet(metadata, id);
}
