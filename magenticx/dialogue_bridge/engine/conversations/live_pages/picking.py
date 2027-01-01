"""Pointing at something in a live page: a part of the page's script (:mod:`.page_script`).

The ask bar under the page (the app's) asks the agent for a change, and "this"
has to mean something. The messages, all named ``magenticx:page-…``:

* app to page: ``pick`` ``{on}`` (hovering outlines; a click, a tap or Enter
  picks and never reaches the page), ``clear`` (the outline goes), ``keep``
  (the menu was used, the outline stays), ``where`` ``{id}``;
* page to app: ``picked`` ``{by, at, file, section, inView, element}``,
  ``pick-off`` (Esc in the page), ``press`` (the page was pressed or moved
  under the app's menu), ``here`` ``{id, file, section, inView}`` for ``where``.

Only the parent is listened to, and only real presses count: what the page's
own code dispatches passes by untouched.

**A right click** picks as well (``by: "menu"``), unless the page handles it
itself. To know that, this must be asked last: the listener that decides is
added while the event is on its way down, so it stands behind all the page's.
The browser's own menu stays with Shift, in a text field, on selected text and
for a long touch. What was selected is looked at when the button goes down: a
Mac selects the word under the pointer before the menu opens.

**What the user typed is never told.** Of a field only its label and the
attributes the page's author gives it are; the text of anything around a field
is read around it. Words in capitals by style alone are told as the file has
them, where the agent will look for them.

**Where a picked element is** has the name the user would give it. From the
element outwards, the nearest wins: a few words standing right before it or one
of the boxes around it ("Category" over a row of buttons, which agents seldom
mark as a heading), or the name a group gives itself. The walk ends at the
first box with a heading in it above the element; then it is that heading.
Neighbours of the same kind are stepped over, never taken for a name.

**An element without words** (the bar of a chart) is named by the small box that
stands for the same thing ("8 Aug: 475"), unless that box holds several alike.

**The outline** is one element beside ``<body>``, in the top layer, there only
while something is outlined. It is drawn anew each frame, which follows a
scroll, a resize and the page's own motion alike.
"""

PICKING = r"""
var frame=w.requestAnimationFrame,styles=w.getComputedStyle;
var on=false,hover=null,chosen=null,menu=false,down=null,rest=0,marked=false,pointer="",asked=null;
var host=null,ring=null,drawn="",moving=false,cross=null;
var HEADINGS="h1,h2,h3,h4,h5,h6,[role=heading],legend";
var ROOMS="section,article,aside,nav,fieldset,figure,li,dialog,[role=group],[role=radiogroup]";
var GROUPS="fieldset,section,form,table,[role=group],[role=radiogroup],[role=toolbar],[role=region],[role=list]";
var THINGS=HEADINGS+",a[href],button,input,select,textarea,summary,img,picture,video,canvas,ul,ol,table,[contenteditable],[role=button]";
function attr(el,name){return el.getAttribute(name)||"";}
function shown(el){return el.getClientRects().length>0&&(!el.checkVisibility||el.checkVisibility({visibilityProperty:true}));}
function field(el){
return !!el.isContentEditable||el.matches("select,textarea,[role=textbox],[role=combobox],[role=slider],[role=spinbutton]")||el.matches("input")&&!/^(button|submit|reset|image)$/.test(el.type);
}
function said(el){
if(field(el))return "";
if(styles.call(w,el).textTransform==="none"&&!el.querySelector("input,select,textarea,[contenteditable]"))return el.innerText===undefined?el.textContent:el.innerText;
var out="",left=3000,n,walk=d.createTreeWalker(el,5,function(n){
if(n.nodeType===3)return 1;
return field(n)||n.matches("script,style,noscript,template")||styles.call(w,n).display==="none"?2:3;
});
while(left--&&out.length<5000&&(n=walk.nextNode()))out+=" "+n.nodeValue;
return out;
}
function whole(el){
if(!el||el.nodeType!==1||el===d.documentElement)return d.body;
while(el.ownerSVGElement)el=el.ownerSVGElement;
while(el.isContentEditable&&el.parentElement&&el.parentElement.isContentEditable)el=el.parentElement;
if(el.matches("option,optgroup"))el=el.closest("select")||el;
if(field(el))return el;
var near=el.closest("button,summary,label,[role=button],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch]");
if(near)return near;
near=el.closest("a[href],[role=link]");
return near&&!el.matches("img,picture,video,canvas,table,td,th,h1,h2,h3,h4,h5,h6")&&kind(el)!=="chart"?near:el;
}
function kind(el){
var t=el.localName,r=attr(el,"role"),b;
if(el===d.body)return "section";
if(field(el)||t==="label"||/^(checkbox|radio|switch|option)$/.test(r))return "field";
if(/^(button|summary|input)$/.test(t)||/^(button|tab|menuitem)$/.test(r))return "button";
if(t==="a"||t==="area"||r==="link")return "link";
if(t==="canvas")return "chart";
if(/^(img|picture|video|svg)$/.test(t)){
b=el.getBoundingClientRect();
if(t!=="video"&&b.width<=56&&b.height<=56)return "icon";
return t==="svg"&&(el.querySelector("text")||el.querySelectorAll("rect,line,circle,polyline,path").length>2)?"chart":"image";
}
if(t==="figure")return el.querySelector("svg,canvas")?"chart":"image";
if(el.matches(HEADINGS))return "heading";
if(/^(table|caption|thead|tbody|tfoot|tr)$/.test(t))return "table";
if(/^(ul|ol|dl)$/.test(t))return "list";
if(/^(section|article|main|header|footer|nav|aside|form|fieldset|details|dialog)$/.test(t))return "section";
if([].some.call(el.childNodes,function(n){return n.nodeType===3&&/\S/.test(n.nodeValue);}))return "text";
return el.firstElementChild?"section":"other";
}
function named(el){
return attr(el,"aria-labelledby").split(/\s+/).map(function(id){var x=id&&d.getElementById(id);return x?said(x):"";}).join(" ").trim()||attr(el,"aria-label");
}
function alike(a,b){return a!==b&&a.localName===b.localName&&a.classList[0]===b.classList[0];}
function around(el){
var up=0,box=el.parentElement,text;
while(up++<3&&box&&box!==d.body&&!box.matches(GROUPS+",main,article,ul,ol,dl,tbody,tr")){
if([].some.call(box.children,function(x){return alike(x,el);}))return null;
text=line(named(box)||said(box));
if(text)return text.length>80?null:text;
el=box;
box=el.parentElement;
}
return null;
}
function label(el,sort){
var own=sort==="section"||sort==="table"||sort==="list",picture=/^(image|icon|chart)$/.test(sort);
var name=named(el),tip=attr(el,"title")||attr(el,"placeholder"),x,text="";
if(el===d.body)return line(d.title)||null;
if(sort==="field"){
x=el.localName==="label"?el:el.labels&&el.labels[0];
return line(x&&said(x)||name||tip)||null;
}
if(own){x=el.querySelector(HEADINGS+",caption");text=name||(x?said(x):"");}
if(picture){
x=el.closest("figure");
x=x&&x.querySelector("figcaption");
text=attr(el,"alt")||name||(el.querySelector("title,[alt]")?pictured(el):"")||(x?said(x):"")||tip;
if(!text&&sort!=="chart")return null;
}
return line(text)||line(said(el))||line(name||attr(el,"value")||attr(el,"alt")||tip||pictured(el))||null;
}
function pictured(el){
var x=el.querySelector("title,[alt]:not([alt=''])");
return x?attr(x,"alt")||x.textContent:"";
}
function headings(){
return [].filter.call(d.querySelectorAll(HEADINGS+",label"),function(h){return shown(h)&&(h.localName!=="label"||!h.control);});
}
function plain(el){return !el.matches(THINGS)&&!el.querySelector(THINGS);}
function before(el){
var x=el.previousElementSibling,text;
if(/^(li|tr|td|th|thead|tbody|tfoot|option)$/.test(el.localName))return "";
while(x&&(/^(script|style|template|br|hr)$/.test(x.localName)||alike(x,el)))x=x.previousElementSibling;
if(!x||!/^(span|div|p|strong|b|em|small|label|dt)$/.test(x.localName)||x.control||!plain(x)||x.querySelector("div,p,dl")||!shown(x))return "";
if(x.localName==="p"&&above(el))return "";
if(x.localName!=="dt"&&x.previousElementSibling&&plain(el)&&said(el).trim())return "";
text=line(said(x)).replace(/\s*:$/,"");
return text.length>40||text.split(" ").length>5||!/\p{L}/u.test(text)||/[.!?;,]$/.test(text)?"":text;
}
function above(el){
return [].some.call(el.parentElement.querySelectorAll(HEADINGS),function(h){return h.compareDocumentPosition(el)===4&&shown(h);});
}
function section(el,mine){
var at=el,near=0,text;
mine=mine||"";
if(!el.matches(HEADINGS))while(at!==d.body&&at.parentElement){
text=near++<4?before(at):"";
if(text&&mine.indexOf(text)<0)return text;
if(above(at))break;
at=at.parentElement;
text=at!==d.body&&at.matches(GROUPS)?line(named(at)):"";
if(text&&mine.indexOf(text)<0)return text;
}
return heading(el);
}
function heading(el){
var all=headings(),i,room,text;
for(i=all.length-1;i>=0;i--){
if(all[i]===el||!(all[i].compareDocumentPosition(el)&4))continue;
room=all[i].closest(ROOMS);
if(room&&!room.contains(el))continue;
text=line(said(all[i]));
if(text)return text;
}
return null;
}
function where(){
var top=null,seen=[];
headings().forEach(function(h){
var b=h.getBoundingClientRect(),room=h.closest(ROOMS),text;
if(b.top>=w.innerHeight)return;
if(b.top<=w.innerHeight*0.3&&!(room&&room.getBoundingClientRect().bottom<=0))top=h;
if(seen.length<6&&b.bottom>0&&b.right>0&&b.left<w.innerWidth){
text=line(said(h),120);
if(text&&seen.indexOf(text)<0)seen.push(text);
}
});
return {file:own(w.location.href),section:top&&line(said(top))||seen[0]||null,inView:seen};
}
function path(el){
var out="",part,id,name,same;
while(el){
name=el.localName;
id=attr(el,"id");
if(id&&line(id)===id&&d.querySelectorAll("#"+w.CSS.escape(id)).length===1)part="#"+w.CSS.escape(id);
else{
part=name;
same=el.parentElement?[].filter.call(el.parentElement.children,function(x){return x.localName===name;}):[];
if(same.length>1)part+=":nth-of-type("+(same.indexOf(el)+1)+")";
}
if(out.length+part.length>397)break;
out=part+(out?" > "+out:"");
if(part.charAt(0)==="#"||el===d.body)break;
el=el.parentElement;
}
return line(out,400);
}
function opening(el){
var out="<"+el.localName,typed=field(el);
el.getAttributeNames().forEach(function(name){
if(typed&&!/^(type|name|id|class|role|placeholder|aria-label|contenteditable|list|min|max|step)$/.test(name))return;
var v=line(attr(el,name),100).replace(/"/g,"&quot;");
out+=" "+name+(v?'="'+v+'"':"");
});
return line(out,399)+">";
}
function unframe(){
if(host)host.remove();
host=null;
drawn="";
}
function draw(){
moving=false;
if(hover&&!hover.isConnected)hover=null;
if(chosen&&!chosen.isConnected)chosen=null;
var el=on&&hover||chosen;
if(!el)return unframe();
follow();
if(!host||!host.isConnected){
unframe();
host=d.createElement("div");
host.setAttribute("aria-hidden","true");
host.style.cssText="all:initial!important;display:block!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important";
ring=host.attachShadow({mode:"closed"}).appendChild(d.createElement("div"));
d.documentElement.appendChild(host);
try{host.popover="manual";host.showPopover();}catch(x){}
}
var b=el.getBoundingClientRect(),s=styles.call(w,el);
var x=Math.max(b.left-3,4),y=Math.max(b.top-3,4),r=Math.min(b.right+3,d.documentElement.clientWidth-4),m=Math.min(b.bottom+3,w.innerHeight-4);
var look=!b.width&&!b.height||r-x<4||m-y<4?"display:none":"position:absolute;left:"+x+"px;top:"+y+"px;width:"+(r-x)+"px;height:"+(m-y)+"px;box-shadow:0 0 0 2px #1d4ed8,0 0 0 4px #fff;border-radius:"+["TopLeft","TopRight","BottomRight","BottomLeft"].map(function(c){
var v=s["border"+c+"Radius"].split(" ")[0];
return /%$/.test(v)?v:(parseFloat(v)||0)+3+"px";
}).join(" ");
if(look!==drawn){ring.style.cssText=look;drawn=look;}
}
function follow(){
if(moving)return;
moving=true;
frame.call(w,function(){try{draw();}catch(x){}});
}
function cursor(){try{
if(on&&!cross){cross=new w.CSSStyleSheet();cross.replaceSync(":root,:root *{cursor:crosshair!important}");}
if(cross)d.adoptedStyleSheets=[].filter.call(d.adoptedStyleSheets,function(x){return x!==cross;}).concat(on?[cross]:[]);
}catch(x){}}
function off(){
on=false;
hover=down=null;
cursor();
follow();
}
function press(){
menu=false;
chosen=null;
follow();
tell({type:"magenticx:page-press"});
}
function choose(el,by,x,y){
off();
unframe();
chosen=el=whole(el);
menu=by==="menu";
var at=where(),sort=kind(el),name=label(el,sort)||around(el);
tell({type:"magenticx:page-picked",by:by,at:{x:Math.round(x),y:Math.round(y)},file:at.file,section:section(el,name),inView:at.inView,element:{kind:sort,label:name,path:path(el),html:opening(el)}});
}
function listen(types,then){
types.split(" ").forEach(function(type){
w.addEventListener(type,function(e){try{if(e.isTrusted)then(e,type);}catch(x){}},{capture:true,passive:/^(touch|scroll)/.test(type)});
});
}
function hold(e){
e.stopImmediatePropagation();
if(!/^(touch|pointer)/.test(e.type))e.preventDefault();
}
function selected(x,y){
var s=d.getSelection(),all,i;
if(!s||s.isCollapsed||!s.rangeCount)return false;
if(x===undefined)return true;
all=s.getRangeAt(0).getClientRects();
for(i=0;i<all.length;i++)if(x>=all[i].left&&x<=all[i].right&&y>=all[i].top&&y<=all[i].bottom)return true;
return false;
}
listen("pointerdown pointerup mousedown mouseup click auxclick dblclick dragstart touchstart touchmove touchend",function(e,type){
var from=down;
if(type==="pointerdown"){
pointer=e.pointerType;
marked=selected(e.clientX,e.clientY);
if(menu)press();
if(!on)rest=0;
}
if(!on){
if(rest>e.timeStamp)hold(e);
if(type==="click")rest=0;
return;
}
hold(e);
if(type==="pointerdown")down=e.isPrimary&&!e.button?{el:e.target,x:e.clientX,y:e.clientY}:null;
if(type!=="pointerup"||!from)return;
down=null;
if(Math.abs(e.clientX-from.x)+Math.abs(e.clientY-from.y)>12)return;
rest=e.timeStamp+700;
choose(from.el,"pick",e.clientX,e.clientY);
});
listen("pointermove pointerout pointercancel focusin",function(e,type){
if(!on)return;
if(type==="pointercancel")down=null;
hover=type==="pointermove"||type==="focusin"?whole(e.target):e.relatedTarget?hover:null;
follow();
});
listen("keydown keypress keyup",function(e,type){
var esc=e.key==="Escape",b,el;
if(!esc&&e.key!=="Enter"&&e.key!==" ")return;
if(!on&&!(menu&&esc)){
if(rest>e.timeStamp)hold(e);
if(type==="keyup")rest=0;
return;
}
hold(e);
if(type!=="keydown")return;
if(!on||esc){
rest=e.timeStamp+700;
if(!on)return press();
off();
return tell({type:"magenticx:page-pick-off"});
}
el=hover||d.activeElement;
if(!el||el===d.body||e.repeat)return;
rest=e.timeStamp+700;
b=el.getBoundingClientRect();
choose(el,"pick",b.left+b.width/2,b.top+b.height/2);
});
listen("contextmenu",function(e){
var el=e.target,x=e.clientX,y=e.clientY,by=e.pointerType,b,box;
if(asked)w.removeEventListener("contextmenu",asked);
asked=null;
if(el.nodeType!==1)el=d.body;
if(on){
hold(e);
rest=e.timeStamp+700;
return choose(el,"pick",x,y);
}
box=el.closest("input,textarea,[role=textbox]");
if(e.shiftKey||(by===undefined?pointer:by)==="touch"||el.isContentEditable||(by===""?selected():marked))return;
if(box&&!/^(button|submit|reset|image|checkbox|radio|range|color|file)$/.test(box.type))return;
asked=function(e){try{
w.removeEventListener("contextmenu",asked);
asked=null;
if(!e.isTrusted||e.defaultPrevented)return;
e.preventDefault();
b=el.getBoundingClientRect();
choose(el,"menu",x||b.left,y||b.top);
}catch(x){}};
w.addEventListener("contextmenu",asked);
});
listen("scroll resize",function(e){
if(menu&&chosen&&(e.target===w||e.target.contains(chosen)))press();
});
w.addEventListener("message",function(e){try{
var m=e.data,type=e.isTrusted&&e.source===p&&m&&/^magenticx:page-(pick|clear|keep|where)$/.exec(m.type),at;
if(!type)return;
e.stopImmediatePropagation();
type=type[1];
if(type!=="where")menu=false;
if(type==="clear"){chosen=null;follow();}
if(type==="pick"){
if(m.on!==true)return off();
on=true;
cursor();
}
if(type==="where"&&Number.isSafeInteger(m.id)){
at=where();
tell({type:"magenticx:page-here",id:m.id,file:at.file,section:at.section,inView:at.inView});
}
}catch(x){}});
"""

__all__ = ["PICKING"]
