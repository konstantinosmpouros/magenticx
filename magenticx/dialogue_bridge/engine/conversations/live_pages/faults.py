"""A live page tells the app when its code breaks: a part of the page's script (:mod:`.page_script`).

A script that fails looks like a page that does nothing. This posts the first
error to the frame's parent, once::

    {type: "magenticx:page-error", message, file, line}

What the page handled itself is not told, nor the browser's harmless note about
a ``ResizeObserver``.
"""

FAULTS = r"""
var sent=false;
function send(message,file,at){
message=line(message);
if(sent||/^(Uncaught )?(Error: )?ResizeObserver loop/.test(message))return;
sent=true;
tell({type:"magenticx:page-error",message:message,file:file,line:at>0?at:null});
}
function later(e,then){
if(!sent&&e.isTrusted)wait.call(w,function(){try{if(!e.defaultPrevented)then();}catch(x){}},0);
}
w.addEventListener("error",function(e){try{
var t=e.target,tag=t&&t!==w?t.tagName:"";
if(!tag)later(e,function(){send(e.message||"Script error.",own(e.filename),e.lineno);});
else if(tag==="SCRIPT"||tag==="LINK"&&/\bstylesheet\b/i.test(t.rel)){
var name=own(t.src||t.href);
later(e,function(){send((name||(tag==="LINK"?"A stylesheet":"A script"))+" did not load",name,null);});
}
}catch(x){}},true);
w.addEventListener("unhandledrejection",function(e){later(e,function(){
var r=e.reason,error=r&&typeof r==="object"&&r.message;
var m=/\/output\/[^\/?#]+\/[^?#\s:]+[^\s:]*:(\d+):\d+/.exec(String(error&&r.stack||""));
send("Uncaught (in promise) "+(error?(r.name||"Error")+": "+r.message:r),m&&own(m[0].replace(/(:\d+){2}$/,"")),m?+m[1]:null);
});});
"""

__all__ = ["FAULTS"]
