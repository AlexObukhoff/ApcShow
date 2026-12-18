// Exercise status changes without touching the actual UPS or Cinnamon panel.
const {GLib} = imports.gi;
const [,source] = GLib.file_get_contents('applet/applet.js');
const catalog = JSON.parse(imports.byteArray.toString(GLib.file_get_contents('applet/ru.json')[1]));
const code = imports.byteArray.toString(source);
for (const [,key] of code.matchAll(/\btr\('([^']+)'\)/g)) {
    if (!catalog[key]) throw Error('Missing translation: '+key);
}
const load = new Function('imports','catalog',code +
    '\nrussian = catalog; return {ApcShow, statusNotice, selectLanguage, tr};');
const timers = new Map();
const mainloop = {
    timeout_add_seconds(seconds, fn) { timers.set(fn, seconds); return fn; },
    source_remove(fn) { timers.delete(fn); }
};
class Actor {
    constructor(props) { Object.assign(this,props); }
    add() {}
    add_actor() {}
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
const {ApcShow,statusNotice,selectLanguage,tr} = load({
    mainloop,
    ui: {popupMenu:{PopupMenuItem:Item,PopupSubMenuMenuItem:Submenu},applet:{TextIconApplet:class {}}, main:{uiGroup:new Actor()},
        boxpointer:{BoxPointer:Popup,PopupAnimation:{FULL:1}}},
    gi: {GLib,St:{Label:Actor, BoxLayout:Actor, Align:{MIDDLE:1}}}
},catalog);
const mains = {status:'ONLINE',label:'От сети',online:true,line:230,color:'#68e2b2'};
const boost = {...mains,status:'BOOST ONLINE',label:'Повышение',line:208.8};
const trim = {...mains,status:'ONLINE TRIM',label:'Понижение'};
const battery = {status:'ONBATT',label:'От батареи',charge:85,minutes:41,color:'#ffbe68'};
const lost = {error:'COMMLOST'};
function check(ok) { if (!ok) throw Error('Notification check failed'); }

selectLanguage('auto',['ru_RU.UTF-8','en']);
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
app.data = {...battery,label:'Battery power'};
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
