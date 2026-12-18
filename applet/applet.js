const Cairo = imports.cairo;
const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const Main = imports.ui.main;
const BoxPointer = imports.ui.boxpointer;
const {St, Gio, GLib} = imports.gi;

const mint = '#63e4b4', blue = '#86baff', muted = '#aab5c7';
let russian = {};
let language = 'en';

function selectLanguage(mode, locales = GLib.get_language_names()) {
    const preferred = locales.find(name => /^(ru|en)([_.@-]|$)/i.test(name));
    language = mode === 'auto' ? (preferred || 'en').slice(0,2).toLowerCase() : mode;
}

function tr(text) {
    return language === 'ru' && typeof russian[text] === 'string' ? russian[text] : text;
}

function translatedLines(text) {
    return text.split('\n').map(tr).join('\n');
}

const helper = '/usr/local/libexec/apcshow';

function execute(argv, callback) {
    const flags = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE;
    let proc;
    try {
        const launcher = new Gio.SubprocessLauncher({flags});
        if (argv[0] === '/usr/bin/zenity') {
            launcher.setenv('LANGUAGE',language,true);
            launcher.setenv('LC_TIME',language === 'ru' ? 'ru_RU.UTF-8' : 'en_US.UTF-8',true);
        }
        proc = launcher.spawnv(argv);
    } catch (e) {
        callback(false, e.message);
        return;
    }
    proc.communicate_utf8_async(null, null, (p, result) => {
        let ok = false, text;
        try {
            const [, out, err] = p.communicate_utf8_finish(result);
            ok = p.get_successful();
            text = [out, err].filter(Boolean).join('\n').trim();
        } catch (e) {
            text = e.message;
        }
        callback(ok, text);
    });
}

function label(text, color = '#f3f6fc', size = 14, bold = false) {
    return new St.Label({text, style: 'color: '+color+'; font-size: '+size+'px; font-weight: '+(bold ? 'bold' : 'normal')+';'});
}

function row(...items) {
    const box = new St.BoxLayout({style_class: 'apc-row'});
    items.forEach((item, i) => box.add(item, {expand: i === 0, y_fill: false, y_align: St.Align.MIDDLE}));
    return box;
}

function buttonRow(buttons, style = 'apc-row') {
    const box = new St.BoxLayout({style_class: style});
    for (const b of buttons) box.add(b, {expand: true, x_fill: true});
    return box;
}

function button(text, fn, style = '') {
    const b = new St.Button({label: text, can_focus: true,
        style_class: 'apc-action ' + style});
    b.connect('clicked', fn);
    return b;
}

function fmt(value, unit, decimals = 0) {
    return Number.isFinite(value) ? value.toFixed(decimals).replace('.',tr('.')) + unit : '—';
}

function statusNotice(previous, data) {
    if (!previous || previous.status === data.status) return null;
    if (data.error) return {
        title: tr('UPS connection lost'), detail: tr('Waiting for apcupsd'), symbol: '!', color: '#ff8383'
    };

    let title = tr(data.label), symbol = '!', color = data.color;
    const details = [];
    if (data.online) {
        if (data.status === 'BOOST ONLINE') {
            title = tr('Voltage boost');
            symbol = '↑';
        } else if (data.status === 'ONLINE TRIM') {
            title = tr('Voltage trim');
            symbol = '↓';
        } else {
            title = tr('On utility power');
            symbol = '✓';
        }
        if (data.line != null) details.push(tr('Input')+' '+fmt(data.line,' '+tr('V'),1));
        if (data.watts != null) details.push(tr('Load')+' ≈ '+fmt(data.watts,' '+tr('W')));
    } else if (data.status === 'ONBATT') {
        title = tr('On battery power');
        symbol = '↯';
    }
    if (!details.length) {
        if (data.charge != null) details.push(tr('Charge')+' '+fmt(data.charge,'%'));
        if (data.minutes != null) details.push(tr('Remaining')+' '+fmt(data.minutes,' '+tr('min')));
    }
    if (previous.error) details.unshift(tr('Connection restored'));
    if (previous.label === data.label) details.unshift(data.status);
    return {title, symbol, color, detail:details.join('  ·  ') || data.status};
}

function drawing(style, paint) {
    const area = new St.DrawingArea({style});
    area.connect('repaint', actor => {
        const [w,h] = actor.get_surface_size();
        const cr = actor.get_context();
        cr.scale(global.ui_scale,global.ui_scale);
        cr.selectFontFace('Lato', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
        cr.setFontSize(13);
        cr.setSourceRGB(.67,.71,.78);
        paint(cr,w/global.ui_scale,h/global.ui_scale);
        cr.$dispose();
    });
    return area;
}

function powerIcon(charge) {
    const battery = charge !== undefined;
    return drawing(battery ? 'width: 76px; height: 34px;' : 'width: 20px; height: 24px;', cr => {
        cr.setSourceRGB(.39,.89,.71);
        if (battery) {
            cr.setLineWidth(4);
            cr.rectangle(2,2,65,30);
            cr.stroke();
            cr.rectangle(71,10,4,14);
            cr.rectangle(2,2,65*Math.min(100,charge)/100,30);
            cr.fill();
            cr.translate(25,6);
            if (charge >= 50) cr.setSourceRGB(.09,.13,.17);
        }
        cr.moveTo(11,1);
        for (const [x,y] of [[1,13],[8,13],[6,22],[17,9],[10,9]]) cr.lineTo(x,y);
        cr.fill();
    });
}

function loadBar(load) {
    return drawing('height: 14px;', (cr,w,h) => {
        const pitch = (w+3)/20;
        for (let i=0; i<20; i++) {
            const x = Math.round(i*pitch);
            const width = Math.round((i+1)*pitch)-3-x;
            cr.setSourceRGB(.21,.29,.39);
            cr.rectangle(x,0,width,h);
            cr.fill();
            const fraction = Math.min(1,load/5-i);
            if (fraction <= 0) continue;
            if (load > 100) cr.setSourceRGB(1,.51,.51);
            else cr.setSourceRGB(.53,.73,1);
            cr.rectangle(x,0,width*fraction,h);
            cr.fill();
        }
    });
}

function timeScale(axis) {
    return drawing('height: 18px;', (cr,w) => {
        const span = axis.end-axis.start;
        for (let i=0; i<=4; i++) {
            const t = axis.start + span*i/4;
            const stamp = GLib.DateTime.new_from_unix_local(Math.floor(t/1000))
                .format(span < 240000 ? '%H:%M:%S' : '%H:%M');
            const width = cr.textExtents(stamp).xAdvance;
            const x = 47+(w-50)*i/4;
            cr.moveTo(Math.min(w-width,x-width/2),14);
            cr.showText(stamp);
        }
    });
}

function timeline(history, period, now, auto = false) {
    const points = history.filter(p => p.time >= now - period && p.time <= now);
    const end = auto && points.length ? points[points.length-1].time : now;
    const start = auto && points.length > 1 ? points[0].time : end - period;
    const areas = [];
    let selected;

    function hover(actor) {
        let next;
        if (actor.hover && actor.width > 6) {
            const [px,py] = global.get_pointer();
            const [ok,x] = actor.transform_stage_point(px,py);
            if (ok) {
                const msPerPixel = (end-start)/(actor.width-6);
                const target = start + (x-3)*msPerPixel;
                let i = 0;
                while (i < points.length && points[i].time < target) i++;
                const left = points[i-1], right = points[i];
                const closest = !right || (left && target-left.time < right.time-target) ? left : right;
                const connected = left && right && right.time-left.time <= 25000;
                if (closest && (connected || Math.abs(target-closest.time) <= 5*msPerPixel))
                    next = closest;
            }
        }
        if (next !== selected) {
            selected = next;
            for (const area of areas) area.queue_repaint();
        }
        return false;
    }
    return {points, start, end, areas, hover, get selected() {return selected;}};
}

function graph(axis, key, color, height, formatValue, digits = 1) {
    const area = new St.DrawingArea({style: 'height: '+height+'px;', reactive: true, track_hover: true});
    axis.areas.push(area);
    area.connect('motion-event', axis.hover);
    area.connect('notify::hover', axis.hover);
    const points = axis.points.filter(p => Number.isFinite(p[key]));
    const values = points.map(p => p[key]);
    const min = Math.min(...values), max = Math.max(...values);
    const step = 10 ** -digits;
    const margin = Math.max(step,(max-min)*.2);
    const lo = Math.max(0, Math.floor((min-margin)/step)*step);
    const hi = Math.ceil((max+margin)/step)*step;
    const rgb = color.slice(1).match(/../g).map(hex => parseInt(hex,16)/255);
    let background;
    area.connect('repaint', actor => {
        const [w,h] = actor.get_surface_size();
        const xAt = p => 3 + (w-6)*(p.time-axis.start)/(axis.end-axis.start);
        const edge = 6 * global.ui_scale;
        const yAt = p => edge + (h-2*edge)*(hi-p[key])/(hi-lo);
        // Reuse the plotted day of samples while the pointer moves.
        if (!background || background.getWidth() !== w || background.getHeight() !== h) {
            background = new Cairo.ImageSurface(Cairo.Format.ARGB32,w,h);
            const cr = new Cairo.Context(background);
            cr.setSourceRGBA(.65,.77,.94,.13);
            for (const y of [edge,h/2,h-edge]) cr.rectangle(0,y,w,1);
            cr.fill();
            cr.setLineWidth(2);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            // Close each continuous segment separately so gaps stay empty.
            let first = 0;
            for (let i=0; i<points.length; i++) {
                const p = points[i], x = xAt(p), y = yAt(p);
                if (i === first) cr.moveTo(x,y);
                else cr.lineTo(x,y);
                if (points[i+1] && points[i+1].time-p.time <= 25000) continue;
                cr.setSourceRGB(...rgb);
                if (i !== first) {
                    cr.strokePreserve();
                    cr.lineTo(x,h-edge);
                    cr.lineTo(xAt(points[first]),h-edge);
                    cr.setSourceRGBA(...rgb,.13);
                    cr.fill();
                }
                if (i === first || i === points.length-1) {
                    cr.newPath();
                    cr.arc(x,y,3,0,Math.PI*2);
                    cr.setSourceRGB(...rgb);
                    cr.fill();
                }
                first = i+1;
            }
            cr.$dispose();
        }
        const cr = actor.get_context();
        cr.setSourceSurface(background,0,0);
        cr.paint();
        cr.setLineWidth(2);
        const nearest = axis.selected;
        if (nearest && Number.isFinite(nearest[key])) {
            const x = xAt(nearest), y = yAt(nearest), time = nearest.time, value = nearest[key];
            const stamp = GLib.DateTime.new_from_unix_local(Math.floor(time/1000)).format('%H:%M:%S');
            const text = stamp+'   '+formatValue(value);
            cr.setSourceRGBA(...rgb,.65);
            cr.rectangle(x-.5,0,1,h);
            cr.fill();
            cr.arc(x,y,4,0,Math.PI*2);
            cr.setSourceRGB(...rgb);
            cr.fillPreserve();
            cr.setSourceRGB(1,1,1);
            cr.stroke();
            cr.selectFontFace('DejaVu Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
            cr.setFontSize(12 * global.ui_scale);
            const width = cr.textExtents(text).xAdvance + 16;
            const left = x + width + 10 <= w ? x + 10 : Math.max(0,x-width-10);
            const half = 11 * global.ui_scale;
            cr.setSourceRGBA(.04,.08,.14,.96);
            cr.rectangle(left,h/2-half,width,2*half);
            cr.fill();
            cr.setSourceRGB(...rgb);
            cr.moveTo(left+8,h/2+4*global.ui_scale);
            cr.showText(text);
        }
        cr.$dispose();
    });
    return {area, lo, hi};
}

class ApcShow extends Applet.TextIconApplet {
    constructor(metadata, orientation, height, id) {
        super(orientation, height, id);
        this.binary = metadata.path + '/apcshow';
        this.set_show_label_in_vertical_panels(false);
        this.manager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.manager.addMenu(this.menu);
        this.card = new St.BoxLayout({vertical: true, style_class: 'apc-card'});
        this.menu.addActor(this.card);
        this.history = [];
        this.span = 0;
        this.expanded = false;
        this.data = {error:'Connecting…'};
        this.settings = new Settings.AppletSettings(this,metadata.uuid,id);
        this.setupLanguageMenu();
        this.refresh();
        this.timer = Mainloop.timeout_add_seconds(10, () => {this.refresh(); return true;});
    }

    setupLanguageMenu() {
        const submenu = new PopupMenu.PopupSubMenuMenuItem('');
        this._applet_context_menu.addMenuItem(submenu);
        const items = new Map();
        const update = mode => {
            selectLanguage(mode);
            submenu.label.set_text(tr('Language'));
            items.get('auto').setLabel(tr('Automatic'));
            for (const [key,item] of items) item.setShowDot(key === mode);
            this.dismissNotice();
            this.updatePanel();
        };
        for (const [key,name] of [['auto','Automatic'],['ru','Русский'],['en','English']]) {
            const item = new PopupMenu.PopupMenuItem(name);
            items.set(key,item);
            submenu.menu.addMenuItem(item);
            item.connect('activate', () => {
                this.settings.setValue('language',key);
                update(key);
            });
        }
        const saved = this.settings.getValue('language');
        update(items.has(saved) ? saved : 'auto');
    }

    dismissNotice() {
        if (this.noticeTimer) {
            Mainloop.source_remove(this.noticeTimer);
            this.noticeTimer = 0;
        }
        if (this.notice) {
            this.notice.destroy();
            this.notice = null;
        }
    }

    showNotice(notice, model) {
        this.dismissNotice();
        const popup = new BoxPointer.BoxPointer(this._orientation);
        this.notice = popup;
        popup.hide();
        popup.add_style_class_name('apc-notice');
        const content = new St.BoxLayout({style_class:'apc-notice-body'});
        const mark = label(notice.symbol,notice.color,24,true);
        mark.add_style_class_name('apc-notice-mark');
        content.add(mark,{y_fill:false,y_align:St.Align.MIDDLE});
        const lines = new St.BoxLayout({vertical:true,style:'spacing: 4px;'});
        const time = GLib.DateTime.new_now_local().format('%H:%M:%S');
        lines.add_actor(row(label(model,muted,13),label(time,muted,13)));
        lines.add_actor(label(notice.title,notice.color,18,true));
        lines.add_actor(label(notice.detail,'#f4f6fb',14));
        content.add(lines,{expand:true});
        popup.bin.set_child(content);
        Main.uiGroup.add_actor(popup);
        popup.setPosition(this._applet_icon_box,0.5);
        popup.open(BoxPointer.PopupAnimation.FULL);
        this.noticeTimer = Mainloop.timeout_add_seconds(5, () => {
            this.noticeTimer = 0;
            popup.close(BoxPointer.PopupAnimation.FULL, () => {
                if (this.notice === popup) this.dismissNotice();
            });
            return false;
        });
    }

    refresh() {
        if (this.polling) return;
        this.polling = true;
        execute([this.binary, this.history.length ? '--poll' : '--restore'], (ok, text) => {
            this.polling = false;
            if (this.removed) return;
            try {
                this.data = ok ? JSON.parse(text) : {error: text};
            } catch (e) {
                this.data = {error: 'Invalid response from APC Show'};
            }
            const d = this.data;
            const now = d.time || Date.now();
            if (d.history) {
                this.history = d.history;
                delete d.history;
            }
            this.history = this.history.filter(p => p.time >= now-86400000 && p.time < now);
            if (!d.error) this.history.push({...d, time: now});
            this.updatePanel();
            if (!(this.servicing && d.error)) {
                const previous = this.lastStatus;
                const notice = statusNotice(previous,d);
                this.lastStatus = d;
                if (notice) this.showNotice(notice,d.model || previous.model || 'APC Show');
            }
        });
    }

    updatePanel() {
        const d = this.data;
        this.set_applet_icon_symbolic_name(d.error ? 'battery-missing-symbolic' :
            d.online ? 'battery-full-charged-symbolic' : 'battery-caution-symbolic');
        this.set_applet_label(d.error ? 'UPS —' : (d.online ? '' : tr(d.label)+'  ') +
            fmt(d.charge,'%')+' · '+fmt(d.minutes,' '+tr('min')));
        const details = [d.model+' · '+tr(d.label), tr('Battery')+'  '+fmt(d.battery,' '+tr('V'),1),
            tr('Transfers to battery')+'  '+fmt(d.transfers,''), tr('Battery replacement')+'  '+(d.date || '—')];
        if (d.driver === 'MODBUS UPS Driver') details.push(tr('Adjust the alarm on the UPS panel'));
        this.set_applet_tooltip(translatedLines(d.error || d.historyError || details.join('\n')));
        if (this.menu.isOpen) this.render();
    }

    render() {
        const d = this.data, big = this.expanded, card = this.card;
        card.destroy_all_children();
        card.set_style_class_name(big ? 'apc-card' : 'apc-card apc-compact');
        card.set_style('width: '+(big ? 484 : 324)+'px;');
        const add = actor => card.add_actor(actor);
        if (d.error) {
            add(label(this.busy ? tr('UPS maintenance') : 'APC Show', mint, 18));
            const msg = label(translatedLines(d.error), muted);
            msg.clutter_text.line_wrap = true;
            add(msg);
            add(button(tr('Retry'), () => this.refresh()));
            return;
        }
        const title = new St.BoxLayout({style_class: 'apc-row'});
        if (big) title.add(powerIcon(), {y_fill:false, y_align:St.Align.MIDDLE});
        title.add(label(d.model,'white',big ? 21 : 19,true));
        add(row(title,label('●  '+tr(d.label),d.color,14,true)));

        if (big) {
            const metrics = new St.BoxLayout({style_class:'apc-metrics'});
            for (const [name,value] of [[tr('Charge'),fmt(d.charge,'%')],[tr('Runtime left'),fmt(d.minutes,' '+tr('min'))],
                                        [tr('On battery'),fmt(d.onBattery,' '+tr('s'))]]) {
                const col = new St.BoxLayout({vertical:true,style:'width: 152px; spacing: 3px;'});
                col.add_actor(label(name,muted));
                col.add_actor(label(value,'white',26,true));
                metrics.add_actor(col);
            }
            add(metrics);
        } else {
            const charge = new St.BoxLayout({style_class:'apc-metrics'});
            charge.add_actor(powerIcon(d.charge ?? 0));
            charge.add_actor(label(fmt(d.charge,'%'),'white',27,true));
            add(row(charge,label(fmt(d.minutes,' '+tr('min')),'white',26,true)));
        }

        if (Number.isFinite(d.load)) {
            const load = new St.BoxLayout({style_class:'apc-row'});
            load.add(label(tr('Load'),muted),{y_fill:false,y_align:St.Align.MIDDLE});
            load.add(label(fmt(d.load,'%',1),d.load > 100 ? '#ff8383' : blue,16,true));
            load.add(loadBar(d.load),{expand:true,x_fill:true,y_fill:false,y_align:St.Align.MIDDLE});
            add(load);
        }
        if (big) {
            const periods = [[0,tr('Auto')],[15,tr('15 min')],[60,tr('1 hour')],[360,tr('6 hours')],[1440,tr('24 hours')]];
            add(buttonRow(periods.map(([n,name]) => button(name, () => {
                this.span = n;
                this.render();
            },n === this.span ? 'apc-active' : '')), 'apc-periods'));
        }

        const auto = !big || this.span === 0;
        const minutes = big ? (this.span || 1440) : 60;
        const axis = timeline(this.history,minutes*60000,Date.now(),auto);
        const plot = (key,name,unit,color,digits,showTime = false) => {
            const formatValue = v => (key==='watts' ? '≈ ' : '') + fmt(v,unit,digits);
            const {area,lo,hi} = graph(axis,key,color,big ? 78 : 64,formatValue,digits);
            const section = new St.BoxLayout({vertical:true,style_class:'apc-chart'});
            section.add_actor(row(label(name,big ? 'white' : muted,big ? 16 : 15,big),
                label(formatValue(d[key]),color,big ? 18 : 16,true)));
            if (big) {
                const chart = new St.BoxLayout({style_class:'apc-row'});
                chart.add_actor(drawing('width: 36px;', (cr,w,h) => {
                    cr.moveTo(0,11);
                    cr.showText(fmt(hi,'',digits));
                    cr.moveTo(0,h-2);
                    cr.showText(fmt(lo,'',digits));
                }));
                chart.add(area,{expand:true,x_fill:true});
                section.add_actor(chart);
            } else section.add_actor(area);
            if (showTime) {
                if (auto && axis.points.length < 2) section.add_actor(label(tr('Collecting data…'),muted,13));
                else if (big) section.add_actor(timeScale(axis));
                else {
                    const start = GLib.DateTime.new_from_unix_local(Math.floor(axis.start/1000));
                    section.add_actor(row(label(start.format('%H:%M'),muted,13),label(tr('now'),muted,13)));
                }
            }
            add(section);
        };
        if (d.line != null) plot('line',tr('Input voltage'),' '+tr('V'),mint,1);
        else plot('battery',tr('Battery voltage'),' '+tr('V'),mint,1);
        if (d.watts != null) plot('watts',tr('Load power'),' '+tr('W'),blue,0,true);
        else if (d.load != null) plot('load',tr('Load'),'%',blue,1,true);
        else plot('charge',tr('Battery charge'),'%',blue,1,true);

        const footer = new St.BoxLayout({vertical:true,style_class:'apc-footer'});
        if (d.historyError) footer.add_actor(label(tr('Could not save history'),'#ffbe68',13));
        const toggle = () => { this.expanded = !big; this.render(); };
        const controls = [];
        if (big) {
            footer.add_actor(row(label(tr('Last self-test'),muted),label(d.test ? tr(d.test) : tr('No data'),muted)));
            if (d.line == null || d.watts == null)
                footer.add_actor(label(tr('Input and power require LINEV, LOADPCT and NOMPOWER'),muted,13));
            if (d.online && GLib.file_test(helper,GLib.FileTest.IS_EXECUTABLE)) {
                controls.push(button(tr('Self-test'),()=>this.action('test',tr('Start a self-test')),'apc-primary'),
                    button(tr('Battery replacement'),()=>this.action('date',tr('Save battery replacement date'))));
                if (d.driver === 'USB UPS Driver') {
                    footer.add_actor(row(label(tr('Alarm')+' · '+(d.alarm ? tr(d.alarm) : '—'),muted,13),
                        button(tr('Off'),()=>this.action('mute',tr('Disable the alarm'))),
                        button(tr('On'),()=>this.action('sound',tr('Enable the alarm')))));
                }
            } else footer.add_actor(label(d.online ? tr('Run make control in the project folder to enable controls') :
                tr('Controls are available when the UPS is ONLINE'),muted,13));
        }
        controls.push(button(big ? tr('Collapse  ↑') : tr('Details and controls  ↓'),toggle));
        footer.add_actor(buttonRow(controls));
        add(footer);
    }

    action(op, title) {
        if (this.busy) return;
        this.menu.close();
        this.busy = true;
        const confirm = (ok,date) => {
            if (!ok) {this.busy = false; return;}
            const message = title+(date ? ' '+date : '')+'?\n'+tr('apcupsd monitoring will pause for up to 90 seconds.')+
                (op === 'test' ? '\n'+tr('The self-test switches the load to battery power. Save your work.') : '');
            execute(['/usr/bin/zenity','--question','--title=APC Show','--default-cancel',
                '--ok-label='+tr('Continue'),'--cancel-label='+tr('Cancel'),'--no-markup','--text='+message], approved => {
                if (!approved) {this.busy = false; return;}
                const args = ['/usr/bin/pkexec',helper,op];
                if (date) args.push(date);
                this.servicing = true;
                execute(args, (success,output) => {
                    this.servicing = false;
                    this.busy = false;
                    if (!this.removed) this.refresh();
                    execute(['/usr/bin/zenity',success ? '--info' : '--error','--no-markup',
                        '--title=APC Show','--ok-label='+tr('Close'),'--text='+(translatedLines(output) || (success ? tr('Command sent') : tr('Command cancelled')))],()=>{});
                });
            });
        };
        if (op === 'date') execute(['/usr/bin/zenity','--calendar','--date-format=%F',
            '--ok-label='+tr('Select'),'--cancel-label='+tr('Cancel'),'--title='+tr('Battery replacement')],confirm);
        else confirm(true,'');
    }

    on_applet_clicked() {
        this.dismissNotice();
        if (!this.menu.isOpen) this.render();
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        this.removed = true;
        this.settings.finalize();
        this.dismissNotice();
        Mainloop.source_remove(this.timer);
        this.menu.destroy();
    }
}

function main(metadata, orientation, height, id) {
    const [,bytes] = GLib.file_get_contents(metadata.path+'/ru.json');
    russian = JSON.parse(imports.byteArray.toString(bytes));
    return new ApcShow(metadata, orientation, height, id);
}
