const {GLib} = imports.gi;
const [,source] = GLib.file_get_contents('applet/applet.js');
const catalog = JSON.parse(imports.byteArray.toString(GLib.file_get_contents('applet/ru.json')[1]));
const code = imports.byteArray.toString(source);
for (const [,key] of code.matchAll(/\btr\('([^']+)'\)/g)) {
    if (!catalog[key]) throw Error('Missing translation: '+key);
}
const load = new Function('imports','catalog',code +
    '\nrussian = catalog; return {ApcShow, statusNotice, selectLanguage, tr, mockExecute:fn => execute=fn};');
const timers = new Map();
const mainloop = {
    timeout_add_seconds(seconds, fn) { timers.set(fn, seconds); return fn; },
    source_remove(fn) { timers.delete(fn); }
};
class Actor {
    constructor(props) { Object.assign(this,props); }
    children = [];
    add(actor) { this.children.push(actor); }
    add_actor(actor) { this.add(actor); }
    destroy_all_children() { this.children = []; }
    set_style_class_name() {}
    set_style() {}
    connect() {}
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
let maintenance = false;
const {ApcShow,statusNotice,selectLanguage,tr,mockExecute} = load({
    mainloop,
    ui: {popupMenu:{PopupMenuItem:Item,PopupSubMenuMenuItem:Submenu},applet:{TextIconApplet:class {}}, main:{uiGroup:new Actor()},
        boxpointer:{BoxPointer:Popup,PopupAnimation:{FULL:1}}},
    gi: {GLib:{__proto__:GLib,file_test:path => path === '/run/apcshow/restart' && maintenance},
        St:{Label:Actor,DrawingArea:Actor,Button:Actor, BoxLayout:Actor, Align:{MIDDLE:1}}}
},catalog);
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

const app = Object.create(ApcShow.prototype);
app._orientation = 2;
app._applet_icon_box = new Actor();
app.showNotice(statusNotice(mains,boost),'UPS');
const first = app.notice;
check(first.visible && first.side === 2 && first.anchor === app._applet_icon_box);
app.showNotice(statusNotice(boost,battery),'UPS');
check(!first.visible && timers.size === 1 && timers.get(app.noticeTimer) === 5);
check(app.noticeTimer() === false && !app.notice);

selectLanguage('auto',['en_US','ru']);
check(statusNotice(mains,boost).detail.includes('208.8 V'));
selectLanguage('auto',['fr_FR','C']);
check(tr('Language') === 'Language');
let saved = 'en', submenu;
app.settings = {getValue:()=>saved, setValue:(key,value)=>saved=value};
app._applet_context_menu = {addMenuItem:item=>submenu=item};
app.menu = {isOpen:false};
app.data = battery;
app.set_applet_icon_symbolic_name = () => {};
app.set_applet_tooltip = () => {};
app.set_applet_label = text => app.panelText = text;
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

app.history = [];
app.updatePanel = () => {};
function refresh(mode, data) {
    mockExecute((argv,done) => {
        check(argv[1] === mode);
        done(true,JSON.stringify(data.error ? data : {...mains,...data}));
    });
    app.refresh();
}
refresh('--restore',{time:100,restoreError:'read failed'});
refresh('--restore',{time:200,history:[{time:10},{time:100}]});
check(app.history.map(p=>p.time).join() === '10,100,200');
refresh('--poll',{time:100});
check(app.history.map(p=>p.time).join() === '10,100');
refresh('--poll',{time:86400100});
check(app.history.map(p=>p.time).join() === '100,86400100');

check(Object.keys(app.history[1]).sort().join() === 'battery,charge,line,load,time,watts');
let notices = 0;
app.showNotice = () => notices++;
app.busy = true;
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
    app.data = {...mains,charge:83,load:20,model:'APC'};
    app.history = [{time:Date.now()-10000,line:230,charge:83,load:20}];
    app.render();
    const [chart] = app.axis.areas;
    const footer = app.card.children.at(-1);
    app.data.charge = 82;
    app.history.push({time:Date.now(),line:229,charge:82,load:21});
    app.render();
    check(app.axis.areas[0] === chart && chart.redrawn && app.axis.points.length === 2);
    check(app.card.children.at(-1) === footer);
    const containsCharge = actor => actor.text === '82%' || actor.children.some(containsCharge);
    check(containsCharge(app.card));
}
