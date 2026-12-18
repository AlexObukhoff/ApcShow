// Run the applet's drawing callback with native Cairo and a simulated pointer.
const Cairo = imports.cairo;
const {GLib} = imports.gi;
const [,source] = GLib.file_get_contents('applet/applet.js');
const loadGraph = new Function('imports','global',imports.byteArray.toString(source)+'\nreturn {graph,timeline,timeScale,powerIcon,loadBar};');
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
const {graph,timeline,timeScale,powerIcon,loadBar} = loadGraph({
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
        for (const [px,index] of [[3,0],[29,0],[42,1],[200,null],[365,2]]) {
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

// A short history must occupy different widths at each fixed scale.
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
    const icon = powerIcon(charge);
    icon.height = 34;
    icon.queue_repaint();
}

// At 357 px each segment is 15 px wide, with 3 px gaps.
for (const [load,filled] of [[0,0],[12.5,37.5],[100,300],[110,300]]) {
    const bar = loadBar(load);
    let width = 0;
    bar.get_surface_size = () => [357,14];
    bar.get_context = () => ({
        scale(){}, selectFontFace(){}, setFontSize(){}, fill(){}, $dispose(){},
        setSourceRGB(r) { this.active = r > .5; },
        rectangle(x,y,w) { if (this.active) width += w; }
    });
    bar.queue_repaint();
    if (width !== filled) throw Error('Wrong load bar width for '+load+'%');
}
