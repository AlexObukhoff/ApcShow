const {GLib} = imports.gi;
const [,source] = GLib.file_get_contents('applet/dashboard.js');
const catalog = JSON.parse(imports.byteArray.toString(GLib.file_get_contents('applet/ru.json')[1]));
const code = imports.byteArray.toString(source);
for (const [,key] of code.matchAll(/\btr\('([^']+)'\)/g)) {
    if (!catalog[key]) throw Error('Missing translation: '+key);
}
const load = new Function('imports','catalog','global','const module = {};\n'+code +
    '\nrussian = catalog; return {Dashboard,Monitor, statusNotice, selectLanguage, tr, eventKinds, duration, shutdownPlan, mockExecute:fn => execute=fn};');
const timers = new Map();
const mainloop = {
    timeout_add_seconds(seconds, fn) { timers.set(fn, seconds); return fn; },
    idle_add(fn) { timers.set(fn,0); return fn; },
    source_remove(fn) { timers.delete(fn); }
};
class Actor {
    constructor(props) { Object.assign(this,props); }
    children = [];
    clutter_text = {};
    add(actor) { this.children.push(actor); }
    add_actor(actor) { this.add(actor); }
    destroy_all_children() { this.children = []; }
    set_style_class_name() {}
    set_style() {}
    set_policy() {}
    connect(signal,fn) { this[signal] = fn; }
    queue_repaint() { this.redrawn = true; }
    set_text(text) { this.text = text; }
    add_style_class_name() {}
}
class Popup {
    constructor(side) { this.side = side; this.bin = {set_child() {}}; }
    hide() {}
    add_style_class_name() {}
    setPosition(anchor) { this.anchor = anchor; }
    open() { this.visible = true; }
    close(animation, done) { done(); }
    destroy() { this.visible = false; }
}
class Item {
    constructor(name) { this.name = name; }
    setLabel(name) { this.name = name; }
    setShowDot(value) { this.checked = value; }
    connect(signal,fn) { this[signal] = fn; }
}
class Submenu {
    constructor() {
        this.items = [];
        this.label = {set_text:name => this.name = name};
        this.menu = {addMenuItem:item => this.items.push(item)};
    }
}
let maintenance = false, installed = false;
const shell = {logError(e) { throw e; }};
const platform = {
    byteArray:imports.byteArray,
    mainloop,
    ui: {popupMenu:{PopupMenuItem:Item,PopupSubMenuMenuItem:Submenu},applet:{TextIconApplet:class {}}, main:{uiGroup:new Actor()},
        boxpointer:{BoxPointer:Popup,PopupAnimation:{FULL:1}}},
    gi: {Pango:{EllipsizeMode:{NONE:0}},GLib:{__proto__:GLib,file_get_contents:p => GLib.file_get_contents(p.replace('desklet/ru.json','applet/ru.json')),file_test:path => path === '/run/apcshow/restart' ? maintenance : installed},
        St:{Label:Actor,DrawingArea:Actor,Button:Actor, BoxLayout:Actor, ScrollView:Actor, PolicyType:{}, Align:{MIDDLE:1,START:0}}}
};
const {Dashboard,Monitor,statusNotice,selectLanguage,tr,eventKinds,duration,shutdownPlan,mockExecute} = load(platform,catalog,shell);
const mains = {status:'ONLINE',label:'Utility power',online:true,line:230,color:'#68e2b2'};
const boost = {...mains,status:'BOOST ONLINE',label:'Utility · Boost',line:208.8};
const trim = {...mains,status:'ONLINE TRIM',label:'Utility · Trim'};
const battery = {status:'ONBATT',label:'Battery power',charge:85,minutes:41,color:'#ffbe68'};
const lost = {error:'COMMLOST'};
function check(ok) { if (!ok) throw Error('Notification check failed'); }

selectLanguage('auto',['ru_RU.UTF-8','en']);
check(tr(mains.label) === 'От сети' && tr(battery.label) === 'От батареи');
check(tr(boost.label) === 'От сети · Повышение' && tr(trim.label) === 'От сети · Понижение');
check(!statusNotice(null,mains));
check(!statusNotice(mains,{...mains,line:228}));
check(statusNotice(mains,boost).detail.includes('208,8 В'));
check(statusNotice(boost,trim).symbol === '↓');
check(statusNotice(trim,battery).detail.includes('41 мин'));
check(statusNotice(battery,mains).title === 'Питание от сети');
check(statusNotice(mains,lost));
check(!statusNotice(lost,{error:'timeout'}));
check(statusNotice(lost,mains).detail.includes('восстановлена'));

const app = Object.create(Dashboard.prototype);
app.host = {};
const monitor = app.monitor = new Monitor();
monitor.views.add(app);
app.host._orientation = 2;
app.host._applet_icon_box = new Actor();
app.showNotice(statusNotice(mains,boost),'UPS');
const first = app.notice;
check(first.visible && first.side === 2 && first.anchor === app.host._applet_icon_box);
app.showNotice(statusNotice(boost,battery),'UPS');
check(!first.visible && timers.size === 1 && timers.get(app.noticeTimer) === 5);
check(app.noticeTimer() === false && !app.notice);

selectLanguage('auto',['en_US','ru']);
check(statusNotice(mains,boost).detail.includes('208.8 V'));
selectLanguage('auto',['fr_FR','C']);
check(tr('Language') === 'Language');
let saved = 'en', submenu;
app.settings = {getValue:()=>saved, setValue:(key,value)=>saved=value};
app.host._applet_context_menu = {addMenuItem:item=>submenu=item};
app.host.menu = {isOpen:false};
monitor.data = battery;
app.host.set_applet_icon_symbolic_name = () => {};
app.host.set_applet_tooltip = () => {};
app.host.set_applet_label = text => app.panelText = text;
app.setupLanguageMenu();
check(submenu.name === 'Language' && app.panelText.includes('41 min'));
submenu.items[1].activate();
check(saved === 'ru' && submenu.name === 'Язык' && app.panelText.includes('От батареи'));
app.setupLanguageMenu();
check(submenu.items[1].checked && app.panelText.includes('41 мин'));
submenu.items[2].activate();
check(submenu.items[2].checked && !submenu.items[1].checked && app.panelText.includes('Battery power'));
submenu.items[0].activate();
check(saved === 'auto' && submenu.items[0].checked);

monitor.history = [];
app.updatePanel = () => {};
function refresh(mode, data) {
    mockExecute((argv,done) => {
        check(argv[1] === mode);
        done(true,JSON.stringify(data.error ? data : {...mains,...data}));
    });
    monitor.refresh();
}
refresh('--restore',{time:100,restoreError:'read failed'});
refresh('--restore',{time:200,history:[{time:10},{time:100}]});
check(monitor.history.map(p=>p.time).join() === '10,100,200');
refresh('--poll',{time:100});
check(monitor.history.map(p=>p.time).join() === '10,100');
refresh('--poll',{time:86400100});
check(monitor.history.map(p=>p.time).join() === '100,86400100');

check(Object.keys(monitor.history[1]).sort().join() === 'battery,charge,line,load,minutes,output,status,time,watts');
let notices = 0;
app.showNotice = () => notices++;
monitor.busy = true;
refresh('--poll',lost);
check(notices === 1);
refresh('--poll',mains);
check(notices === 2);
maintenance = true;
refresh('--poll',lost);
check(notices === 2);
maintenance = false;
refresh('--poll',lost);
check(notices === 3);

app.card = new Actor();
app.span = 0;
for (const expanded of [false,true]) {
    app.expanded = expanded;
    monitor.data = {...mains,charge:83,load:20,model:'APC'};
    monitor.history = [{time:Date.now()-10000,line:230,charge:83,load:20}];
    app.render();
    const [chart] = app.axis.areas;
    const footer = app.card.children.at(-1);
    monitor.data.charge = 82;
    monitor.history.push({time:Date.now(),line:229,charge:82,load:21});
    app.render();
    check(app.axis.areas[0] === chart && chart.redrawn && app.axis.points.length === 2);
    check(app.card.children.at(-1) === footer);
    const containsCharge = actor => actor.text === '82%' || actor.children.some(containsCharge);
    check(containsCharge(app.card));
}

// Reuse one card while fields appear and disappear between polls.
const statusOnly = {...mains,model:'APC',line:null};
const labels = actor => [actor.text,actor.label,...actor.children.flatMap(labels)].filter(Boolean);
function display(fields,keys) {
    monitor.data = {...statusOnly,...fields};
    monitor.history = [{time:Date.now()-10000,line:210},{...monitor.data,time:Date.now()}];
    app.render();
    const text = labels(app.card);
    check(!text.includes('—') && !text.includes('No data'));
    check(app.axis.areas.length === keys.length && keys.every(k=>text.includes(k)));
    check(text.includes('Auto') === (app.expanded && keys.length > 0));
    return text;
}
selectLanguage('en');
for (const expanded of [false,true]) {
    app.expanded = expanded;
    display({},[]);
    check(app.card.children.length === 1);
    display({minutes:0},['Runtime left']);
    check(app.axis.points.length === 1);
    display({charge:0},['Battery charge']);
    display({battery:27,charge:100,minutes:71,onBattery:0},['Battery voltage','Battery charge']);
    display({load:0,line:0},['Input voltage','Load']);
    display({load:20,watts:140,line:230},['Input voltage','Load power']);
}
app.expanded = true;
const steady = display({line:230,output:230,temperature:30.6},['Input voltage']);
check(steady.includes('30.6 °C') && steady.includes('Min. 210.0 · Max. 230.0 V') && !steady.includes('No boost or trim'));
const boosted = display({...boost,output:233.9},['Voltage: input → output']);
check(boosted.includes('208.8') && boosted.includes('233.9') && boosted.includes('▮ Boost: 1 time, < 1 min'));
app.expanded = false;
check(!display({...boost,output:233.9},['Input voltage']).some(text => String(text).includes('Boost: 1')));
app.expanded = true;
const isoDate = years => new Date(Date.now()-years*31557600000).toISOString().slice(0,10);
const warning = 'Battery is over 3 years old. Plan a replacement';
const aged = display({watts:90,date:isoDate(3.5)},['Load power']);
check(aged.includes(warning) && aged.includes('3.5 years') && aged.includes('Energy for the period') && aged.includes('≈ 0 Wh'));
const fresh = display({date:isoDate(.5)},[]);
check(!fresh.includes(warning) && fresh.includes('0.5 years'));
app.expanded = false;
check(display({date:isoDate(3.5)},[]).includes(warning) && !display({date:isoDate(.5)},[]).includes(warning));
app.expanded = true;
for (const [,name] of Object.values(eventKinds)) check(catalog[name]);
check(['0 s','8 s','3 min 12 s','2 min','1 h 5 min','2 h'].join() === [0,8,192,120,3930,7205].map(duration).join());
const at = (day,hour) => new Date(2026,11,day,hour,6).getTime();
const events = [{time:at(28,14),kind:'outage',seconds:192,active:false,reason:'Low line voltage'},
    {time:at(28,10),kind:'test',seconds:9,active:false},{time:at(19,16),kind:'lost',seconds:120,active:false},
    {time:at(6,13),kind:'outage',seconds:8,active:false},{time:at(5,9),kind:'future',seconds:1}];
const journal = {line:230,events,eventsSince:at(5,8)};
const recent = display(journal,['Input voltage']);
check(recent.includes('28 Dec, 14:06') && recent.includes('3 min 12 s') && recent.includes('Reason: Low line voltage'));
check(recent.includes('19 Dec, 16:06') && !recent.includes('6 Dec, 13:06'));
const press = (actor,name) => actor.label === name ? (actor.clicked(),true) : actor.children.some(c => press(c,name));
check(press(app.card,'All events  →'));
const all = labels(app.card);
check(['since 5 Dec','Outages: 2','On battery: 3 min 20 s','6 Dec','13:06','8 s'].every(t => all.includes(t)));
check(!all.includes('Input voltage') && all.filter(t => t === '28 Dec').length === 1);
app.render();
monitor.data = {...monitor.data,charge:81,events:[{time:at(29,1),kind:'outage',seconds:null,active:true},...events]};
app.render();
check(labels(app.card).includes('now') && labels(app.card).includes('On battery: ≥ 3 min 20 s'));
check(press(app.card,'←  Back to charts') && labels(app.card).includes('Input voltage'));
app.expanded = false;
check(!display(journal,['Input voltage']).includes('Power events') && labels(app.card).includes('Details  ↓'));
app.expanded = true;
const plan = (minutes,charge,c,m) => { const p = shutdownPlan({minutes,charge},{charge:c,minutes:m}); return p && [p.work,p.reserve,p.chargeFirst].join(); };
check(plan(100,100,10,5) === '90,10,true' && plan(20,100,10,5) === '15,5,false' && plan(4,50,60,5) === '0,4,false');
check(plan(null,100,10,5) === null && plan(100,0,10,5) === null);
const limits = {line:230,charge:100,minutes:100,limitCharge:5,limitMinutes:3,controls:true};
check(display(limits,['Input voltage','Battery charge']).includes('at 5% or 3 min') && !labels(app.card).includes('Change  →'));
installed = true;
display(limits,['Input voltage','Battery charge']);
check(press(app.card,'Change  →') && labels(app.card).includes('Current: 5%'));
check(press(app.card,'−') && labels(app.card).includes('5%'));
check(press(app.card,'+') && labels(app.card).includes('10%') && labels(app.card).includes('Left for shutdown ≈ 10 min'));
const calls = [];
mockExecute((argv,done) => calls.push({argv,done}));
app.host.menu.close = () => {};
monitor.busy = false;
check(press(app.card,'Save') && press(app.card,'Save') && calls.length === 1);
check(calls[0].argv.join(' ') === '/usr/bin/pkexec /usr/local/libexec/apcshow limits 10 3');
calls[0].done(false,'Unknown command');
check(app.page === 'limits' && !monitor.busy && calls.at(-1).argv.at(-1).includes('make control'));
monitor.polling = false;
check(press(app.card,'Save'));
calls.at(-1).done(true,'Shutdown limits saved');
check(app.page === null);
monitor.polling = false;
app.render();
check(press(app.card,'Change  →'));
monitor.data = {...monitor.data,controls:false,online:false,status:'ONBATT'};
app.render();
check(!labels(app.card).includes('Save'));
app.page = null;
const usb = {driver:'USB UPS Driver',controls:true,alarm:'No alarm'};
const sound = display(usb,[]);
check(sound.includes('Off') && !sound.includes('Self-test') && !sound.includes('Battery replacement'));
const modbus = display({...usb,driver:'MODBUS UPS Driver',date:'2026-11-15',test:'OK'},[]);
check(!modbus.includes('Off') && modbus.includes('Self-test') && modbus.includes('Battery replacement'));
installed = false;
monitor.data = statusOnly;
let tooltip;
app.host.set_applet_tooltip = text => tooltip = text;
Dashboard.prototype.updatePanel.call(app);
check(app.panelText === 'Utility power' && !tooltip.includes('—'));
monitor.busy = false;
refresh('--poll',{device:'one',time:101});
refresh('--restore',{device:'one',time:102,history:[]});
refresh('--poll',{device:'two',time:103});
check(monitor.history.length === 1 && monitor.history[0].time === 103);
refresh('--restore',{device:'two',time:104,history:[{time:20}]});
check(monitor.history.map(p=>p.time).join() === '20,103,104');

timers.clear();
const preferences = {};
class Store {
    constructor(host,uuid) {
        this.values = preferences[uuid] ??= {language:'en'};
    }
    getValue(key) { return this.values[key]; }
    setValue(key,value) { this.values[key] = value; }
    finalize() { this.closed = true; }
}
platform.ui.settings = {AppletSettings:Store, DeskletSettings:Store};
shell.desklet_container = {};
shell.workspace_manager = {get_active_workspace:()=>({
    get_work_area_for_monitor:()=>({x:1000,y:30,width:1000,height:800})
})};
platform.ui.main.layoutManager = {findMonitorIndexForActor:()=>1};
platform.ui.desklet = {Desklet:class {
    actor = new Actor({x:1700,y:500,width:400,height:600,
        get_parent:()=>shell.desklet_container,
        set_position(x,y) { this.x = x; this.y = y; }});
    _menu = {addMenuItem:item => this.languageMenu = item};
    setHeader(title) { this.title = title; }
    setContent(card) { this.card = card; }
}};
platform.ui.applet = {
    TextIconApplet:class {
        _applet_context_menu = {addMenuItem:item => this.languageMenu = item};
        set_show_label_in_vertical_panels() {}
        set_applet_icon_symbolic_name() {}
        set_applet_label(text) { this.text = text; }
        set_applet_tooltip() {}
    },
    AppletPopupMenu:class {
        addActor(card) { this.card = card; }
        close() { this.isOpen = false; }
        toggle() { this.isOpen = !this.isOpen; }
        destroy() {}
    }
};
platform.ui.popupMenu.PopupMenuManager = class { addMenu() {} };
const read = file => imports.byteArray.toString(GLib.file_get_contents(file)[1]);
const dialogs = [];
let polls = 0, pending, binary;
function createWidget(type) {
    const widgets = load(platform,catalog,shell);
    widgets.mockExecute((argv,done) => {
        if (argv[0].startsWith('/usr/bin/')) return dialogs.push({argv,done});
        polls++;
        binary = argv[0];
        pending = data => done(true,JSON.stringify(data));
    });
    const main = new Function('imports','require','global',read(type+'/'+type+'.js')+'\nreturn main;')(
        platform, path => { check(path === './dashboard'); return widgets; }, shell);
    const meta = JSON.parse(read(type+'/metadata.json'));
    meta.path = type;
    return main(meta,1,24,1);
}
const panel = createWidget('applet');
const desktop = createWidget('desklet');
check(polls === 1 && timers.size === 1 && desktop.title === 'APC Show');
const tick = [...timers.keys()][0];
pending({...mains,model:'APC',charge:85,minutes:41,history:[],time:Date.now()});
check(desktop.dashboard.monitor === panel.dashboard.monitor && desktop.dashboard.axis.points.length === 1);
check(!desktop.dashboard.expanded && desktop.card === desktop.dashboard.card);
desktop.languageMenu.items[1].activate();
check(desktop.languageMenu.name === 'Язык' && panel.languageMenu.name === 'Language');
desktop.card.children.at(-1).children.at(-1).children.at(-1).clicked();
check(desktop.dashboard.expanded);
desktop.actor['notify::allocation']();
const idle = desktop.fitIdle;
timers.delete(idle);
check(!idle() && desktop.actor.x === 1600 && desktop.actor.y === 230);
desktop.card.children[2].children[1].clicked();
check(desktop.dashboard.span === 15);
panel.on_applet_clicked();
check(panel.menu.isOpen && panel.dashboard.axis.points.length === 1);
panel.on_applet_removed_from_panel();
tick();
check(binary === 'desklet/apcshow' && polls === 2);
pending({...battery,time:Date.now()});
check(!desktop.dashboard.notice && timers.size === 1);
desktop.on_desklet_removed();
check(timers.size === 0 && desktop.dashboard.settings.closed);
const reloaded = createWidget('desklet');
check(reloaded.dashboard.expanded && reloaded.dashboard.span === 15 && reloaded.languageMenu.name === 'Язык');
pending({...mains,history:[]});
const retryTick = reloaded.dashboard.monitor.timer;
retryTick();
pending({error:'No response from apcupsd within 5 seconds.',timedOut:true});
const beforeRetry = polls;
for (let i = 0; i < 5; i++) retryTick();
check(polls === beforeRetry);
retryTick();
check(polls === beforeRetry + 1);
pending({error:'timeout',timedOut:true});
reloaded.card.children.at(-1).clicked();
check(polls === beforeRetry + 2);
pending(mains);
retryTick();
check(polls === beforeRetry + 3);
pending(mains);
const late = createWidget('applet');
check(!late.dashboard.notice);
reloaded.dashboard.monitor.refresh();
pending(battery);
check(late.dashboard.notice.visible);

late.dashboard.action('test','Test');
reloaded.dashboard.action('mute','Mute');
check(dialogs.length === 1 && dialogs[0].argv[1] === '--question');
dialogs.shift().done(false);
reloaded.dashboard.action('mute','Mute');
dialogs.shift().done(true);
late.dashboard.action('test','Test');
check(dialogs.length === 1 && dialogs[0].argv[2] === 'mute');
dialogs.shift().done(true,'');
check(!late.dashboard.monitor.busy && late.dashboard.monitor.polling && dialogs.shift().argv[1] === '--info');
late.on_applet_removed_from_panel();
reloaded.actor['notify::allocation']();
reloaded.on_desklet_removed();
pending(mains);
check(timers.size === 0);

const launches = [];
const Gio = {
    SubprocessFlags:imports.gi.Gio.SubprocessFlags,
    SubprocessLauncher:class {
        spawnv(argv) {
            launches.push(argv.join(' '));
            if (argv[0] === 'missing') throw Error('missing');
            return {
                communicate_utf8_async(input,cancel,done) { done(this); },
                communicate_utf8_finish() { return [true,JSON.stringify({...mains,history:[]}),null]; },
                get_successful() { return argv[1] === '--restore'; }
            };
        }
    }
};
const fallback = load({...platform,gi:{...platform.gi,Gio}},catalog,shell);
const shared = new fallback.Monitor();
const broken = {binary:'missing',onReading() {}};
shared.views.add(broken);
shared.views.add({binary:'working',onReading() {}});
shared.refresh();
check(shared.data.online && launches.join() === 'missing --restore,working --restore');
shared.views.delete(broken);
shared.views.add(broken);
shared.refresh();
check(shared.data.error && launches.length === 3 && launches[2] === 'working --poll');
