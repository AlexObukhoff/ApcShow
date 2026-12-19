const Cairo = imports.cairo;
const {GLib} = imports.gi;
const [,source] = GLib.file_get_contents('applet/dashboard.js');
const loadGraph = new Function('imports','global','const module = {};\n'+imports.byteArray.toString(source)+'\nreturn {graph,graphColumns,timeline,timeScale,powerIcon,loadBar};');
let pointer;
class DrawingArea {
    connect(signal, callback) { this[signal] = callback; }
    queue_repaint() { this.repaint(this); }
    transform_stage_point(x) { return [true,x]; }
    get_surface_size() { return [366,this.height]; }
    get_context() {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32,366,this.height);
        const cr = new Cairo.Context(surface);
        this.text = '';
        this.ticks = [];
        const draw = cr.showText.bind(cr);
        cr.showText = t => { this.text = t; this.ticks.push(t); draw(t); };
        return cr;
    }
}
const {graph,graphColumns,timeline,timeScale,powerIcon,loadBar} = loadGraph({
    cairo: Cairo,
    ui: {applet: {TextIconApplet: class {}}},
    gi: {GLib,St: {DrawingArea}}
}, {get_pointer: () => [pointer,10], ui_scale: 1});

for (const height of [64,78]) {
    const points = [{time:0,v:201,w:61},{time:10000,v:209,w:82},{time:60000,v:207,w:70}];
    const axis = timeline(points,3600000,60500,true);
    if (axis.start !== 0 || axis.end !== 60000) throw Error('Wrong time range');
    const a = graph(axis,'v','#68e2b2',height,v => v+' В').area;
    const b = graph(axis,'w','#89bdff',height,v => v+' Вт').area;
    for (const area of [a,b]) {
        area.height = height;
        area.width = 366;
        area.queue_repaint();
    }
    for (const area of [a,b]) {
        area.hover = true;
        for (const [px,index] of [[3,0],[29,0],[33,1],[42,1],[200,null],[365,2]]) {
            pointer = px;
            area['motion-event'](area);
            if (index === null) {
                if (a.text || b.text) throw Error('Tooltip in gap');
            } else if (!a.text.endsWith(points[index].v+' В') ||
                       !b.text.endsWith(points[index].w+' Вт') ||
                       a.text.slice(0,8) !== b.text.slice(0,8)) {
                throw Error('Unsynchronized tooltips at '+px);
            }
        }
        area.hover = false;
        area['notify::hover'](area);
        if (a.text || b.text) throw Error('Tooltip still visible');
    }
    const short = timeline(points,15000,60000);
    if (short.points.length !== 1 || short.start >= short.end) throw Error('Single point');
}

const now = 86400000;
const samples = [{time:now-150000,v:201},{time:now,v:207}];
for (const minutes of [15,60,360,1440]) {
    const axis = timeline(samples,minutes*60000,now);
    if (axis.end !== now || axis.start !== now-minutes*60000)
        throw Error('Wrong fixed range: '+minutes);
    const scale = timeScale(axis);
    scale.height = 18;
    scale.queue_repaint();
    const clock = t => GLib.DateTime.new_from_unix_local(t/1000).format('%H:%M');
    if (scale.ticks.length !== 5 || scale.ticks[0] !== clock(axis.start) ||
        scale.ticks[2] !== clock((axis.start+axis.end)/2) || scale.ticks[4] !== clock(axis.end))
        throw Error('Wrong axis labels: '+minutes);
    const {area} = graph(axis,'v','#68e2b2',78,v => v+' В');
    area.width = 366;
    area.height = 78;
    area.hover = true;
    pointer = 363 - 360*150000/(minutes*60000);
    area['motion-event'](area);
    if (!area.text.endsWith('201 В')) throw Error('Wrong position: '+minutes);
    pointer = 3;
    area['motion-event'](area);
    if (area.text) throw Error('Tooltip before first sample');
}

for (const charge of [undefined,0,50,100]) {
    const icon = powerIcon(charge === undefined ? undefined : () => charge);
    icon.height = 34;
    icon.queue_repaint();
}

imports.gi.versions.Gdk = '3.0';
const {Gdk} = imports.gi;
const segment = 16, gap = 3, width = 20*(segment+gap)-gap;
function pixels(load) {
    const bar = loadBar(() => load);
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32,width,14);
    bar.get_surface_size = () => [width,14];
    bar.get_context = () => new Cairo.Context(surface);
    bar.queue_repaint();
    return Gdk.pixbuf_get_from_surface(surface,0,7,width,1).get_pixels();
}
const empty = pixels(0);
for (const [load,filled] of [[12.5,40],[100,320],[110,320]]) {
    const row = pixels(load);
    for (let x=0; x<width; x++) {
        const i = x*4, offset = x%(segment+gap);
        const active = offset < segment && Math.floor(x/(segment+gap))*segment+offset < filled;
        const changed = row[i] !== empty[i] || row[i+1] !== empty[i+1] || row[i+2] !== empty[i+2];
        if (changed !== active) throw Error('Wrong fill at '+x+' for '+load+'%');
    }
}

for (const gap of [24999,25000,25001,600000]) {
    const axis = timeline([{time:now/2-gap/2},{time:now/2+gap/2}],now,now);
    pointer = 183;
    axis.hover({hover:true,width:366,transform_stage_point:x => [true,x]});
    if (!!axis.selected !== (gap <= 25000)) throw Error('Wrong tooltip in gap: '+gap);
}

const dense = [10,70,10,20,30].map((v,i) => ({time:[0,10000,20000,50000,60000][i],v}));
const columns = graphColumns(dense,p=>p.time/100000,p=>p.v);
if (columns.length !== 2 || !columns[1].start) throw Error('Merged a gap within one pixel');
if (columns[0].y !== 30 || columns[0].top !== 10 || columns[0].bottom !== 70)
    throw Error('Lost a spike or wrong column average');
if (columns[1].y !== 30 || columns[1].x !== .6) throw Error('Averaged the latest sample');

const day = timeline([...dense,{time:now,v:20}],now,now,true);
const series = graph(day,'v','#68e2b2',78,v => v+' V');
const chart = series.area;
chart.width = 366;
chart.height = 78;
chart.hover = true;
pointer = 3 + 360*10000/now;
chart['motion-event'](chart);
if (!chart.text.endsWith('70 V') || series.hi < 70 || series.lo > 10)
    throw Error('Dense chart lost raw hover value or axis limits');
