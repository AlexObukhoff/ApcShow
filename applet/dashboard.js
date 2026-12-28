const Cairo = imports.cairo;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const Main = imports.ui.main;
const BoxPointer = imports.ui.boxpointer;
const {St, Gio, GLib, Pango} = imports.gi;

const mint = '#63e4b4', blue = '#86baff', amber = '#ffbe68', red = '#ff8383', muted = '#aab5c7';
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

function execute(argv, callback, fallbackBinary) {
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
        if (fallbackBinary) return execute([fallbackBinary, ...argv.slice(1)], callback);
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

function regulation(status) {
    return /\bBOOST\b/.test(status) ? '↑' : /\bTRIM\b/.test(status) ? '↓' : '';
}

// Each state lasts until the next sample unless the history has a gap.
function regulationRuns(points) {
    const runs = [];
    points.forEach((p,i) => {
        const mark = regulation(p.status);
        if (!mark) return;
        const next = points[i+1];
        const end = next && next.time-p.time <= MAX_GAP_MS ? next.time : p.time;
        const last = runs[runs.length-1];
        if (last && last.mark === mark && last.end === p.time) {
            last.end = end;
            last.points.push(p);
        } else runs.push({mark,start:p.time,end,points:[p]});
    });
    return runs;
}

function regulationSummary(points, runs) {
    // Samples recorded by older versions have no status.
    if (!runs.length) return points.every(p => p.status) ? tr('No boost or trim') : '';
    const kinds = [['↑',tr('Boost')],['↓',tr('Trim')]].filter(([mark]) => runs.some(r => r.mark === mark));
    return kinds.map(([mark,name]) => {
        const own = runs.filter(r => r.mark === mark), n = own.length;
        const minutes = Math.round(own.reduce((sum,r) => sum+r.end-r.start,0)/60000);
        const plural = language === 'ru' ? n%10 >= 2 && n%10 <= 4 && (n%100 < 12 || n%100 > 14) : n !== 1;
        return (kinds.length > 1 ? mark+' ' : '▮ '+name+': ')+n+' '+tr(plural ? 'times' : 'time')+', '+
            (minutes ? minutes : '< 1')+' '+tr('min');
    }).join(' · ');
}

// Watt-hours delivered to the load. Gaps in the history are not counted.
function energy(points) {
    return points.reduce((sum,p,i) => {
        const next = points[i+1];
        const ms = next ? next.time-p.time : 0;
        return Number.isFinite(p.watts) && ms <= MAX_GAP_MS ? sum+p.watts*ms/3600000 : sum;
    },0);
}

// APC lead-acid batteries usually last 3 to 5 years.
const BATTERY_YEARS = 3;

function batteryAge(date, now = Date.now()) {
    const years = /^\d{4}-\d\d-\d\d$/.test(date) ? (now-Date.parse(date))/31557600000 : NaN;
    return years >= 0 ? years : NaN;
}

const eventKinds = {
    outage:[amber,'Power outage'],
    test:[mint,'Self-test'],
    lost:[red,'No connection to UPS'],
    shutdown:[red,'Computer shutdown started'],
    replace:[red,'Replace battery'],
    detached:[red,'Battery disconnected']
};

function duration(seconds) {
    const parts = [[Math.floor(seconds/3600),'h'],[Math.floor(seconds/60)%60,'min'],[seconds%60,'s']];
    const first = parts.findIndex(([n]) => n > 0);
    return (first < 0 ? parts.slice(2) : parts.slice(first,first+2).filter(([n]) => n > 0))
        .map(([n,unit]) => n+' '+tr(unit)).join(' ');
}

function eventDay(time) {
    const date = new Date(time);
    return date.getDate()+' '+tr('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec').split(' ')[date.getMonth()];
}

function eventRow(event, showDay) {
    const [color,name] = eventKinds[event.kind];
    const clock = GLib.DateTime.new_from_unix_local(Math.floor(event.time/1000)).format('%H:%M');
    const when = label(showDay ? eventDay(event.time)+', '+clock : clock,muted);
    when.set_width?.((showDay ? 96 : 48)*global.ui_scale);
    const text = new St.BoxLayout({vertical:true,style:'spacing: 2px;'});
    text.add_actor(label(tr(name),'white'));
    if (event.reason) text.add_actor(label(tr('Reason')+': '+tr(event.reason),muted,13));
    const box = new St.BoxLayout({style:'spacing: 10px;'});
    const top = {y_fill:false,y_align:St.Align.START};
    box.add(label('●',color,12),top);
    box.add(when,top);
    box.add(text,{expand:true,...top});
    box.add(label(event.active ? tr('now') : event.seconds == null ? '' : duration(event.seconds),'white',14,true),top);
    return box;
}

const clamp = (value, min, max) => Math.max(min,Math.min(max,value));

// The charge estimate is linear. A real battery discharges unevenly.
function shutdownPlan(d, limits) {
    if (!(d.minutes > 0 && d.charge > 0)) return null;
    const byCharge = d.minutes*Math.min(1,limits.charge/d.charge);
    const reserve = Math.min(d.minutes,Math.max(byCharge,limits.minutes));
    return {total:d.minutes,reserve,work:d.minutes-reserve,chargeFirst:byCharge >= limits.minutes};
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
        else if (data.load != null) details.push(tr('Load')+' '+fmt(data.load,'%',1));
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

function powerIcon(readCharge) {
    const battery = readCharge !== undefined;
    return drawing(battery ? 'width: 76px; height: 34px;' : 'width: 20px; height: 24px;', cr => {
        cr.setSourceRGB(.39,.89,.71);
        if (battery) {
            const charge = readCharge();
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

function loadBar(readLoad) {
    return drawing('height: 14px;', (cr,w,h) => {
        const load = readLoad();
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

const MAX_GAP_MS = 25000;

function lowerBound(points, time) {
    let lo = 0, hi = points.length;
    while (lo < hi) {
        const mid = Math.floor((lo+hi)/2);
        if (points[mid].time < time) lo = mid+1;
        else hi = mid;
    }
    return lo;
}

function timeline(history, period, now, auto = false, keys) {
    const areas = [];
    let selected;
    const axis = {areas, hover, update, get selected() {return selected;}};

    function update(samples, time) {
        const points = samples.filter(p => p.time >= time-period && p.time <= time &&
            (!keys || keys.some(key => Number.isFinite(p[key]))));
        axis.points = points;
        axis.end = auto && points.length ? points[points.length-1].time : time;
        axis.start = auto && points.length > 1 ? points[0].time : axis.end-period;
        selected = undefined;
    }

    function hover(actor) {
        const {points,start,end} = axis;
        let next;
        if (actor.hover && actor.width > 6) {
            const [px,py] = global.get_pointer();
            const [ok,x] = actor.transform_stage_point(px,py);
            if (ok) {
                const msPerPixel = (end-start)/(actor.width-6);
                const target = start + (x-3)*msPerPixel;
                const i = lowerBound(points,target);
                const left = points[i-1], right = points[i];
                const closest = !right || (left && target-left.time < right.time-target) ? left : right;
                const connected = left && right && right.time-left.time <= MAX_GAP_MS;
                if (closest && (connected || Math.abs(target-closest.time) <= Math.min(5*msPerPixel,MAX_GAP_MS/2)))
                    next = closest;
            }
        }
        if (next !== selected) {
            selected = next;
            for (const area of areas) area.queue_repaint();
        }
        return false;
    }
    update(history,now);
    return axis;
}

// Compress only the painted line. Hover and axis limits use the original samples.
function graphColumns(points, xAt, yAt) {
    const columns = [];
    for (let i=0; i<points.length; i++) {
        const p = points[i], x = xAt(p), y = yAt(p);
        const start = !i || p.time-points[i-1].time > MAX_GAP_MS;
        const prev = columns[columns.length-1];
        if (start || Math.floor(x) !== Math.floor(prev.x)) {
            columns.push({x,y,start,top:y,bottom:y,count:1});
        } else {
            prev.count++;
            prev.x = Math.floor(x)+.5;
            prev.y += (y-prev.y)/prev.count;
            prev.top = Math.min(prev.top,y);
            prev.bottom = Math.max(prev.bottom,y);
        }
    }
    if (columns.length) {
        const latest = points[points.length-1];
        const last = columns[columns.length-1];
        last.x = xAt(latest);
        last.y = yAt(latest);
    }
    return columns;
}

function graph(axis, key, color, height, formatValue, digits = 1, showRegulation = false) {
    const area = new St.DrawingArea({style: 'height: '+height+'px;', reactive: true, track_hover: true});
    axis.areas.push(area);
    area.connect('motion-event', axis.hover);
    area.connect('notify::hover', axis.hover);
    let background, points, lo, hi, low, high, runs;
    function update() {
        points = axis.points.filter(p => Number.isFinite(p[key]));
        runs = showRegulation ? regulationRuns(points) : [];
        const values = points.map(p => p[key]);
        low = Math.min(...values);
        high = Math.max(...values);
        const outputs = runs.flatMap(r => r.points.map(p => p.output)).filter(Number.isFinite);
        const min = Math.min(low,...outputs), max = Math.max(high,...outputs);
        const step = 10 ** -digits;
        const margin = Math.max(step,(max-min)*.2);
        lo = Math.max(0, Math.floor((min-margin)/step)*step);
        hi = Math.ceil((max+margin)/step)*step;
        background = null;
    }
    update();
    const rgb = color.slice(1).match(/../g).map(hex => parseInt(hex,16)/255);
    area.connect('repaint', actor => {
        const [w,h] = actor.get_surface_size();
        const xAt = p => 3 + (w-6)*(p.time-axis.start)/(axis.end-axis.start);
        const edge = 6 * global.ui_scale;
        const yOf = v => edge + (h-2*edge)*(hi-v)/(hi-lo);
        const yAt = p => yOf(p[key]);
        if (!background || background.getWidth() !== w || background.getHeight() !== h) {
            background = new Cairo.ImageSurface(Cairo.Format.ARGB32,w,h);
            const cr = new Cairo.Context(background);
            cr.setSourceRGBA(.65,.77,.94,.13);
            for (const y of [edge,h/2,h-edge]) cr.rectangle(0,y,w,1);
            cr.fill();
            for (const run of runs) {
                const left = xAt({time:run.start}), right = Math.max(left+1,xAt({time:run.end}));
                cr.setSourceRGBA(1,.75,.41,.17);
                cr.rectangle(left,edge,right-left,h-2*edge);
                cr.fill();
                const output = graphColumns(run.points.filter(p => Number.isFinite(p.output)),xAt,p => yOf(p.output));
                if (!output.length) continue;
                for (const {x,y,start} of output) {
                    if (start) cr.moveTo(x,y);
                    else cr.lineTo(x,y);
                }
                cr.lineTo(right,output[output.length-1].y);
                cr.setSourceRGB(1,.75,.41);
                cr.setLineWidth(1.25);
                cr.stroke();
            }
            const columns = graphColumns(points,xAt,yAt);
            cr.setSourceRGBA(...rgb,.36);
            for (const {x,top,bottom} of columns) {
                if (bottom > top) cr.rectangle(Math.floor(x),top,1,bottom-top);
            }
            cr.fill();
            cr.setLineWidth(1.25);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            let left;
            for (let i=0; i<columns.length; i++) {
                const {x,y,start} = columns[i];
                if (start) {
                    left = x;
                    cr.moveTo(x,y);
                } else cr.lineTo(x,y);
                if (columns[i+1] && !columns[i+1].start) continue;
                cr.setSourceRGB(...rgb);
                if (!start) {
                    cr.strokePreserve();
                    cr.lineTo(x,h-edge);
                    cr.lineTo(left,h-edge);
                    cr.setSourceRGBA(...rgb,.08);
                    cr.fill();
                }
                if (start || i === columns.length-1) {
                    cr.newPath();
                    cr.arc(x,y,2.5,0,Math.PI*2);
                    cr.setSourceRGB(...rgb);
                    cr.fill();
                }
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
            const mark = showRegulation ? regulation(nearest.status) : '';
            const reading = mark && Number.isFinite(nearest.output) ?
                fmt(value,'',digits)+' → '+formatValue(nearest.output) : formatValue(value);
            const text = stamp+'   '+reading+(mark && '  '+mark);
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
    return {area, update, get lo() {return lo;}, get hi() {return hi;}, get low() {return low;}, get high() {return high;},
        get summary() {return regulationSummary(points,runs);}, get regulated() {return runs.length > 0;}};
}

// Cinnamon loads each widget in its own module, but both run in the same shell.
const monitorKey = Symbol.for('apcshow@AlexObukhoff.monitor');

class Monitor {
    constructor() {
        this.views = new Set();
        this.history = [];
        this.data = {error:'Connecting…'};
    }

    attach(view) {
        this.views.add(view);
        if (this.views.size === 1) {
            this.timer = Mainloop.timeout_add_seconds(10, () => {
                if (this.skipPolls) this.skipPolls--;
                else this.refresh();
                return true;
            });
            this.refresh();
        }
    }

    detach(view) {
        this.views.delete(view);
        if (!this.views.size) {
            Mainloop.source_remove(this.timer);
            delete global[monitorKey];
        }
    }

    refresh() {
        if (this.polling || !this.views.size) return;
        const [first, second] = this.views;
        this.polling = true;
        execute([first.binary, this.restored ? '--poll' : '--restore'], (ok, text) => {
            this.polling = false;
            if (!this.views.size) return;
            try {
                this.data = ok ? JSON.parse(text) : {error: text};
            } catch (e) {
                this.data = {error: 'Invalid response from APC Show'};
            }
            const d = this.data;
            // A stalled apcupsd can retain a worker for every request.
            this.skipPolls = d.timedOut && !this.busy ? 5 : 0;
            const now = d.time || Date.now();
            if (!d.error && this.device !== d.device) {
                this.device = d.device;
                this.history = [];
                this.restored = false;
                this.lastStatus = undefined;
            }
            if (d.history) {
                if (this.history.length) {
                    d.history.length = lowerBound(d.history,this.history[0].time);
                    d.history.push(...this.history);
                }
                this.history = d.history;
                this.restored = true;
                delete d.history;
            }
            const start = lowerBound(this.history,now-86400000);
            const end = lowerBound(this.history,now);
            if (start || end < this.history.length) this.history = this.history.slice(start,end);
            if (!d.error) {
                const {line,battery,watts,load,charge,minutes,output,status} = d;
                this.history.push({time:now,line,battery,watts,load,charge,minutes,output,status});
            }
            this.servicing = !!d.error && GLib.file_test('/run/apcshow/restart',GLib.FileTest.EXISTS);
            for (const view of this.views) {
                try {
                    view.onReading(this.lastStatus);
                } catch (e) {
                    global.logError(e);
                }
            }
            if (!this.servicing) this.lastStatus = d;
        }, second?.binary);
    }
}

class Dashboard {
    constructor(host, metadata, id, desktop) {
        const [,bytes] = GLib.file_get_contents(metadata.path+'/ru.json');
        russian = JSON.parse(imports.byteArray.toString(bytes));
        this.host = host;
        this.desktop = desktop;
        this.binary = metadata.path + '/apcshow';
        this.card = new St.BoxLayout({vertical:true, style_class:'apc-card'});
        const Store = desktop ? Settings.DeskletSettings : Settings.AppletSettings;
        this.settings = new Store(host,metadata.uuid,id);
        this.expanded = desktop && this.settings.getValue('expanded') === true;
        const span = desktop && this.settings.getValue('span');
        this.span = [15,60,360,1440].includes(span) ? span : 0;
        this.monitor = global[monitorKey] ??= new Monitor();
        this.setupLanguageMenu();
        this.monitor.attach(this);
    }

    get data() { return this.monitor.data; }

    setupLanguageMenu() {
        const submenu = new PopupMenu.PopupSubMenuMenuItem('');
        (this.desktop ? this.host._menu : this.host._applet_context_menu).addMenuItem(submenu);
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
        const popup = new BoxPointer.BoxPointer(this.host._orientation);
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
        popup.setPosition(this.host._applet_icon_box,0.5);
        popup.open(BoxPointer.PopupAnimation.FULL);
        this.noticeTimer = Mainloop.timeout_add_seconds(5, () => {
            this.noticeTimer = 0;
            popup.close(BoxPointer.PopupAnimation.FULL, () => {
                if (this.notice === popup) this.dismissNotice();
            });
            return false;
        });
    }

    onReading(previous) {
        this.updatePanel();
        if (this.desktop || this.monitor.servicing) return;
        const d = this.data;
        const notice = statusNotice(previous,d);
        if (notice) this.showNotice(notice,d.model || previous.model || 'APC Show');
    }

    updatePanel() {
        if (this.desktop) return this.render();
        const d = this.data;
        this.host.set_applet_icon_symbolic_name(d.error ? 'battery-missing-symbolic' :
            d.online ? 'battery-full-charged-symbolic' : 'battery-caution-symbolic');
        const summary = [];
        if (d.charge != null) summary.push(fmt(d.charge,'%'));
        if (d.minutes != null) summary.push(fmt(d.minutes,' '+tr('min')));
        if (!summary.length && d.load != null) summary.push(tr('Load')+' '+fmt(d.load,'%',1));
        if (!d.online || !summary.length) summary.unshift(tr(d.label));
        this.host.set_applet_label(d.error ? 'UPS —' : summary.join(' · '));
        const details = [d.model+' · '+tr(d.label)];
        if (d.battery != null) details.push(tr('Battery')+'  '+fmt(d.battery,' '+tr('V'),1));
        if (d.transfers != null) details.push(tr('Transfers to battery')+'  '+fmt(d.transfers,''));
        if (d.date) details.push(tr('Battery replacement')+'  '+d.date);
        if (d.alarm && d.driver === 'MODBUS UPS Driver') details.push(tr('Adjust the alarm on the UPS panel'));
        this.host.set_applet_tooltip(translatedLines(d.error || d.historyError || d.restoreError || details.join('\n')));
        if (this.host.menu.isOpen) this.render();
    }

    render() {
        const d = this.data, big = this.expanded, card = this.card;
        const alarm = d.driver === 'USB UPS Driver' && !!d.alarm;
        const actions = !!(d.test || d.date || alarm);
        const canControl = !!(big && d.controls && GLib.file_test(helper,GLib.FileTest.IS_EXECUTABLE));
        const controlsAvailable = canControl && actions;
        const hasLimits = d.limitCharge != null && d.limitMinutes != null;
        const events = (d.events || []).filter(e => eventKinds[e.kind]);
        const layout = JSON.stringify([language,big,this.page,this.draft,canControl,d.limitCharge,d.limitMinutes,d.events,this.span,d.error,this.monitor.servicing,d.model,d.status,
            d.online,d.controls,controlsAvailable,d.driver,d.test,d.alarm,d.date,batteryAge(d.date) >= BATTERY_YEARS,
            [d.line,d.battery,d.watts,d.load,d.charge,d.minutes,d.onBattery,d.output,d.temperature].map(Number.isFinite),
            d.load > 100,!!d.historyError,!!d.restoreError,!!d.eventsError]);
        const now = Date.now();
        if (this.layout === layout) {
            if (!d.error) {
                this.axis?.update(this.monitor.history,now);
                for (const update of this.updates) update(d);
                const hovered = this.axis?.areas.find(area => area.hover);
                if (hovered) this.axis.hover(hovered);
            }
            return;
        }
        this.layout = layout;
        this.updates = [];
        this.axis = null;
        card.destroy_all_children();
        card.set_style_class_name(big ? 'apc-card' : 'apc-card apc-compact');
        card.set_style('width: '+(big ? 484 : 324)+'px;');
        const add = actor => card.add_actor(actor);
        if (d.error) {
            add(label(this.monitor.servicing ? tr('UPS maintenance') : 'APC Show', mint, 18));
            const msg = label(translatedLines(d.error), muted);
            msg.clutter_text.line_wrap = true;
            add(msg);
            add(button(tr('Retry'), () => this.monitor.refresh()));
            return;
        }
        const live = (value,...style) => {
            const actor = label(value(d),...style);
            this.updates.push(data => actor.set_text(value(data)));
            return actor;
        };
        const redraw = area => {
            this.updates.push(() => area.queue_repaint());
            return area;
        };
        const title = new St.BoxLayout({style_class: 'apc-row'});
        if (big) title.add(powerIcon(), {y_fill:false, y_align:St.Align.MIDDLE});
        title.add(label(d.model,'white',big ? 21 : 19,true));
        add(row(title,label('●  '+tr(d.label),d.color,14,true)));

        const readings = [[tr('Charge'),'charge','%'],[tr('Runtime left'),'minutes',' '+tr('min')],
            [tr('On battery'),'onBattery',' '+tr('s')],
            [tr('Temperature'),'temperature',' °C',1]].filter(([,key]) => d[key] != null);
        if (big && readings.length) {
            const metrics = new St.BoxLayout({style_class:'apc-metrics'});
            for (const [name,key,unit,digits] of readings) {
                const col = new St.BoxLayout({vertical:true,style:'spacing: 3px;'});
                col.add_actor(label(name,muted));
                col.add_actor(live(data => fmt(data[key],unit,digits),'white',26,true));
                metrics.add(col,{expand:true,x_fill:true});
            }
            add(metrics);
        } else if (!big && (d.charge != null || d.minutes != null)) {
            const metrics = new St.BoxLayout({style_class:'apc-metrics'});
            if (d.charge != null) {
                metrics.add_actor(redraw(powerIcon(() => this.data.charge)));
                metrics.add(live(data => fmt(data.charge,'%'),'white',27,true),{expand:true});
            } else metrics.add(label(tr('Runtime left'),muted),{expand:true,y_fill:false,y_align:St.Align.MIDDLE});
            if (d.minutes != null) metrics.add_actor(live(data => fmt(data.minutes,' '+tr('min')),'white',26,true));
            add(metrics);
        }

        if (Number.isFinite(d.load)) {
            const load = new St.BoxLayout({style_class:'apc-row'});
            load.add(label(tr('Load'),muted),{y_fill:false,y_align:St.Align.MIDDLE});
            load.add(live(data => fmt(data.load,'%',1),d.load > 100 ? '#ff8383' : blue,16,true));
            load.add(redraw(loadBar(() => this.data.load)),{expand:true,x_fill:true,y_fill:false,y_align:St.Align.MIDDLE});
            add(load);
        }
        const open = page => {
            this.page = page;
            this.render();
        };
        if (this.page === 'limits' && canControl && hasLimits) return this.renderLimits(add,live,redraw);
        if (big && this.page === 'journal' && events.length) {
            const outages = events.filter(e => e.kind === 'outage');
            add(row(label(tr('Power events'),'white',16,true),label(tr('since')+' '+eventDay(d.eventsSince),muted)));
            const total = new St.BoxLayout({style_class:'apc-row apc-total'});
            total.add(label(tr('Outages')+': '+outages.length,'white',14,true),{expand:true});
            total.add_actor(label(tr('On battery')+': '+(outages.some(e => e.seconds == null) ? '≥ ' : '')+
                duration(outages.reduce((sum,e) => sum+(e.seconds || 0),0)),'white',14,true));
            add(total);
            const list = new St.BoxLayout({vertical:true,style:'spacing: 9px;'});
            let day;
            for (const event of events) {
                if (day !== eventDay(event.time)) list.add_actor(label(day = eventDay(event.time),muted,13));
                list.add_actor(eventRow(event,false));
            }
            const scroll = new St.ScrollView({style:'max-height: 420px;'});
            scroll.set_policy(St.PolicyType.NEVER,St.PolicyType.AUTOMATIC);
            scroll.add_actor(list);
            add(scroll);
            add(buttonRow([button(tr('←  Back to charts'),() => open(null))]));
            return;
        }
        const charts = [];
        const volts = ' '+tr('V');
        if (d.line != null) charts.push(['line',tr('Input voltage'),volts,mint,1]);
        else if (d.battery != null) charts.push(['battery',tr('Battery voltage'),volts,mint,1]);
        if (d.watts != null) charts.push(['watts',tr('Load power'),' '+tr('W'),blue,0]);
        else if (d.load != null) charts.push(['load',tr('Load'),'%',blue,1]);
        const nextColor = () => charts[0]?.[3] === mint ? blue : mint;
        if (charts.length < 2 && d.charge != null) charts.push(['charge',tr('Battery charge'),'%',nextColor(),1]);
        if (charts.length < 2 && d.minutes != null) charts.push(['minutes',tr('Runtime left'),' '+tr('min'),nextColor(),0]);
        if (big && charts.length) {
            const periods = [[0,tr('Auto')],[15,tr('15 min')],[60,tr('1 hour')],[360,tr('6 hours')],[1440,tr('24 hours')]];
            add(buttonRow(periods.map(([n,name]) => button(name, () => {
                this.span = n;
                if (this.desktop) this.settings.setValue('span',n);
                this.render();
            },n === this.span ? 'apc-active' : '')), 'apc-periods'));
        }

        const auto = !big || this.span === 0;
        const minutes = big ? (this.span || 1440) : 60;
        const axis = this.axis = timeline(this.monitor.history,minutes*60000,now,auto,charts.map(c => c[0]));
        const height = charts.length === 1 ? (big ? 116 : 86) : (big ? 78 : 64);
        const plot = (key,name,unit,color,digits,showTime = false) => {
            const formatValue = v => (key==='watts' ? '≈ ' : '') + fmt(v,unit,digits);
            const series = graph(axis,key,color,height,formatValue,digits,big && key === 'line');
            this.updates.push(series.update);
            const area = redraw(series.area);
            const section = new St.BoxLayout({vertical:true,style_class:'apc-chart'});
            if (big && key === 'line' && d.output != null && regulation(d.status)) {
                section.add_actor(row(label(tr('Voltage: input → output'),'white',16,true),
                    live(data => fmt(data.line,'',digits),color,18,true),label('→',muted,18,true),
                    live(data => fmt(data.output,'',digits),amber,18,true),label(tr('V'),color,18,true)));
            } else section.add_actor(row(label(name,big ? 'white' : muted,big ? 16 : 15,big),
                live(data => formatValue(data[key]),color,big ? 18 : 16,true)));
            if (big) {
                const chart = new St.BoxLayout({style_class:'apc-row'});
                chart.add_actor(redraw(drawing('width: 36px;', (cr,w,h) => {
                    cr.moveTo(0,11);
                    cr.showText(fmt(series.hi,'',digits));
                    cr.moveTo(0,h-2);
                    cr.showText(fmt(series.lo,'',digits));
                })));
                chart.add(area,{expand:true,x_fill:true});
                section.add_actor(chart);
            } else section.add_actor(area);
            if (big && key === 'line') {
                const events = [amber,muted].map(shade => live(() =>
                    series.regulated === (shade === amber) ? series.summary : '',shade,13));
                section.add_actor(row(live(() => tr('Min.')+' '+fmt(series.low,'',digits)+' · '+
                    tr('Max.')+' '+fmt(series.high,unit,digits),muted,13),...events));
                const showEvents = () => events.forEach(e => { e.visible = !!e.text; });
                showEvents();
                this.updates.push(showEvents);
            }
            if (showTime) {
                const wait = label(tr('Collecting data…'),muted,13);
                const scale = big ? redraw(timeScale(axis)) : row(
                    live(() => GLib.DateTime.new_from_unix_local(Math.floor(axis.start/1000)).format('%H:%M'),muted,13),
                    label(tr('now'),muted,13));
                section.add_actor(wait);
                section.add_actor(scale);
                const showScale = () => {
                    wait.visible = auto && axis.points.length < 2;
                    scale.visible = !wait.visible;
                };
                showScale();
                this.updates.push(showScale);
            }
            if (big && key === 'watts') {
                section.add_actor(row(label(tr('Energy for the period'),muted,13),live(() => {
                    const wh = energy(axis.points);
                    return '≈ '+(wh < 1000 ? fmt(wh,' '+tr('Wh')) : fmt(wh/1000,' '+tr('kWh'),2));
                },muted,13)));
            }
            add(section);
        };
        charts.forEach((chart,i) => plot(...chart,i === charts.length-1));

        if (!charts.length && !readings.length && !actions && !events.length && !d.historyError && !d.restoreError) return;
        if (big && events.length) {
            const recent = new St.BoxLayout({vertical:true,style_class:'apc-footer apc-events'});
            recent.add_actor(row(label(tr('Power events'),'white',16,true),
                button(tr('All events  →'),() => open('journal'),'apc-link')));
            for (const event of events.slice(0,3)) recent.add_actor(eventRow(event,true));
            add(recent);
        }
        const footer = new St.BoxLayout({vertical:true,style_class:'apc-footer'});
        if (d.historyError) footer.add_actor(label(tr('Could not save history'),'#ffbe68',13));
        if (d.eventsError) footer.add_actor(label(tr('Could not read power events'),amber,13));
        if (d.restoreError) footer.add_actor(label(tr('Some history records could not be read'),'#ffbe68',13));
        const toggle = () => {
            this.expanded = !big;
            if (this.desktop) this.settings.setValue('expanded',this.expanded);
            this.render();
        };
        const controls = [];
        const old = batteryAge(d.date) >= BATTERY_YEARS;
        if (old) footer.add_actor(label(tr('Battery is over 3 years old. Plan a replacement'),amber,13));
        if (big) {
            if (Number.isFinite(batteryAge(d.date))) footer.add_actor(row(label(tr('Battery age'),muted),
                live(data => fmt(batteryAge(data.date),' '+tr('years'),1),old ? amber : muted)));
            if (d.test) footer.add_actor(row(label(tr('Last self-test'),muted),label(tr(d.test),muted)));
            if (hasLimits) {
                const limits = row(label(tr('Computer shutdown'),muted),label(tr('at')+' '+fmt(d.limitCharge,'%')+' '+
                    tr('or')+' '+fmt(d.limitMinutes,' '+tr('min')),muted));
                if (canControl) limits.add_actor(button(tr('Change  →'),() => {
                    this.draft = {charge:clamp(d.limitCharge,5,50),minutes:clamp(d.limitMinutes,3,30)};
                    open('limits');
                },'apc-link'));
                footer.add_actor(limits);
            }
            if (controlsAvailable) {
                if (d.test) controls.push(button(tr('Self-test'),()=>this.action('test',tr('Start a self-test')),'apc-primary'));
                if (d.date) controls.push(button(tr('Battery replacement'),()=>this.action('date',tr('Save battery replacement date'))));
                if (alarm) {
                    footer.add_actor(row(label(tr('Alarm')+' · '+tr(d.alarm),muted,13),
                        button(tr('Off'),()=>this.action('mute',tr('Disable the alarm'))),
                        button(tr('On'),()=>this.action('sound',tr('Enable the alarm')))));
                }
            } else if (actions) {
                const reason = !d.online ? tr('Controls are available when the UPS is ONLINE') :
                    !d.controls ? tr('Requires ONLINE status and apcupsd 3.14.14 over USB or Modbus') :
                    tr('Run make control in the project folder to enable controls');
                footer.add_actor(label(reason,muted,13));
            }
        }
        const expand = actions ? tr('Details and controls  ↓') : tr('Details  ↓');
        controls.push(button(big ? tr('Collapse  ↑') : expand,toggle));
        footer.add_actor(buttonRow(controls));
        add(footer);
    }

    renderLimits(add, live, redraw) {
        const d = this.data, draft = this.draft;
        const text = (value,size) => {
            const actor = label(value,muted,size);
            actor.clutter_text.line_wrap = true;
            actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            return actor;
        };
        const close = () => {
            this.page = null;
            this.render();
        };
        add(label(tr('Computer shutdown'),'white',16,true));
        add(text(tr('On battery power, the computer shuts down as soon as either limit is reached.'),14));
        const stepper = (name,key,current,unit,step,min,max) => {
            const change = by => () => {
                this.draft = {...draft,[key]:clamp(draft[key]+by,min,max)};
                this.render();
            };
            const names = new St.BoxLayout({vertical:true,style:'spacing: 3px;'});
            names.add_actor(label(name,'white'));
            names.add_actor(label(tr('Current')+': '+fmt(current,unit),muted,13));
            const value = label(fmt(draft[key],unit),'white',18,true);
            value.add_style_class_name('apc-step-value');
            const box = new St.BoxLayout({style_class:'apc-stepper'});
            box.add_actor(button('−',change(-step),'apc-step'));
            box.add(value,{y_fill:false,y_align:St.Align.MIDDLE});
            box.add_actor(button('+',change(step),'apc-step'));
            add(row(names,box));
        };
        stepper(tr('Remaining charge'),'charge',d.limitCharge,'%',5,5,50);
        // The helper also refuses more than half of the current runtime.
        const most = d.minutes == null ? 30 : clamp(Math.floor(d.minutes/2),3,30);
        stepper(tr('Remaining runtime'),'minutes',d.limitMinutes,' '+tr('min'),1,3,most);
        if (shutdownPlan(d,draft)) {
            const plan = data => shutdownPlan(data,draft) || {total:0,reserve:0,work:0};
            const about = minutes => '≈ '+fmt(minutes,' '+tr('min'));
            const box = new St.BoxLayout({vertical:true,style_class:'apc-plan'});
            box.add_actor(row(label(tr('At the current load'),'white',14,true),live(data => tr('total')+' '+about(plan(data).total),muted)));
            box.add_actor(redraw(drawing('height: 14px;',(cr,w,h) => {
                const {total,work} = plan(this.data);
                if (!total) return;
                const split = Math.round(w*work/total);
                cr.setSourceRGB(.39,.89,.71);
                cr.rectangle(0,0,Math.max(0,split-2),h);
                cr.fill();
                cr.setSourceRGB(1,.75,.41);
                cr.rectangle(split+1,0,w-split-1,h);
                cr.fill();
            })));
            box.add_actor(row(live(data => tr('Running')+' '+about(plan(data).work),mint,13),
                live(data => tr('Left for shutdown')+' '+about(plan(data).reserve),amber,13)));
            box.add_actor(live(data => plan(data).chargeFirst ? tr('The charge limit is reached first.') :
                tr('The runtime limit is reached first.'),muted,13));
            add(box);
        }
        add(text(tr('An administrator password is required. apcupsd restarts and monitoring pauses briefly.'),13));
        add(buttonRow([button(tr('Cancel'),close),button(tr('Save'),() => {
            if (draft.charge === d.limitCharge && draft.minutes === d.limitMinutes) return close();
            if (this.monitor.busy) return;
            if (!this.desktop) this.host.menu.close();
            this.monitor.busy = true;
            this.runHelper(['limits',String(draft.charge),String(draft.minutes)],success => {
                if (success) this.page = null;
            });
        },'apc-primary')]));
    }

    runHelper(args, done) {
        execute(['/usr/bin/pkexec',helper,...args], (success,output) => {
            this.monitor.busy = false;
            done?.(success);
            this.monitor.refresh();
            if (args[0] === 'limits' && output.includes('Unknown command'))
                output = 'Run make control in the project folder to update controls';
            execute(['/usr/bin/zenity',success ? '--info' : '--error','--no-markup',
                '--title=APC Show','--ok-label='+tr('Close'),'--text='+(translatedLines(output) || (success ? tr('Command sent') : tr('Command cancelled')))],()=>{});
        });
    }

    action(op, title) {
        if (this.monitor.busy) return;
        if (!this.desktop) this.host.menu.close();
        this.monitor.busy = true;
        const confirm = (ok,date) => {
            if (!ok) {this.monitor.busy = false; return;}
            const message = title+(date ? ' '+date : '')+'?\n'+tr('Monitoring will pause. The operation has a 90-second limit. Restarting apcupsd may take longer.')+
                (op === 'test' ? '\n'+tr('The self-test switches the load to battery power. Save your work.') : '');
            execute(['/usr/bin/zenity','--question','--title=APC Show','--default-cancel',
                '--ok-label='+tr('Continue'),'--cancel-label='+tr('Cancel'),'--no-markup','--text='+message], approved => {
                if (!approved) {this.monitor.busy = false; return;}
                this.runHelper(date ? [op,date] : [op]);
            });
        };
        if (op === 'date') execute(['/usr/bin/zenity','--calendar','--date-format=%F',
            '--ok-label='+tr('Select'),'--cancel-label='+tr('Cancel'),'--title='+tr('Battery replacement')],confirm);
        else confirm(true,'');
    }

    destroy() {
        this.monitor.detach(this);
        this.settings.finalize();
        this.dismissNotice();
    }
}

module.exports = {Dashboard};
