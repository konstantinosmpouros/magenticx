"""The one script a live page gets from us, and how its html is sent with it.

The app shows a page in a sandboxed frame and can see nothing inside it. Each
html file the agent wrote therefore leaves the live route with one small script
in front (:func:`with_page_script`), which speaks with the frame's parent by
``postMessage``. It has two parts: it tells of an error (:mod:`.faults`) and
lets the user point at something (:mod:`.picking`).

Only what is served has it: the stored version and the ZIP stay as written.

**The script** is fixed text with nothing of the user in it. It listens before
the page's own code runs, takes itself out of the document, leaves no name
behind, and changes nothing the page looks like or does until it is asked to.
The page's address is a secret, so it is taken out of every text and a file is
named by its path in the page's folder. It adds no line break: a line the
browser names is the line in the agent's file.

**Details of the page's own files.** The sandbox gives the page no origin, so
for it every file is foreign, and of an error in a foreign script a browser
tells nothing. ``crossorigin`` on the ``<script src>`` tags, with the route's
``Access-Control-Allow-Origin`` on scripts, gives them back. In the agent's file
it would do harm: a page opened from a folder could then load no script.
"""
from __future__ import annotations

import hashlib
import re

from engine.conversations.live_pages.faults import FAULTS
from engine.conversations.live_pages.picking import PICKING

#: What both parts use: ``own`` names a file by its path in the page's folder,
#: ``line`` makes any text one short line without an address or the token.
_SHARED = r"""
var w=window,p=w.parent,d=document,wait=w.setTimeout;
if(d.currentScript)d.currentScript.remove();
if(p===w)return;
var token=(w.location.pathname.split("/live/")[1]||"").split("/")[0];
function own(url){
var m=/\/output\/[^\/?#]+\/([^?#]+)/.exec(String(url||""));
if(!m)return null;
try{return decodeURIComponent(m[1]).slice(0,200);}catch(x){return m[1].slice(0,200);}
}
function line(text,most){
text=String(text).slice(0,5000).replace(/(?:[a-z][a-z0-9+.\-]*:\/\/|\/api\/v1\/pages\/live\/)[^\s'"<>()]+/gi,function(url){return own(url)||"...";});
if(token)text=text.split(token).join("...");
return text.replace(/\s+/g," ").trim().slice(0,most||200);
}
function tell(message){p.postMessage(message,"*");}
"""


def _joined(*parts: str) -> str:
    """The script without line breaks. Kept readable in its modules, so every
    statement there ends in ``;`` or a brace, and there are no comments."""
    return "".join(line.strip() for part in parts for line in part.strip().splitlines())


# Each part on its own: one that fails takes neither the other nor the page along.
_SCRIPT = _joined("(function(){try{", _SHARED, "try{(function(){", FAULTS, "})();}catch(x){}",
                  "try{(function(){", PICKING, "})();}catch(x){}", "}catch(x){}})();")
_TAG = f"<script>{_SCRIPT}</script>".encode()

#: Goes into the ETag, as another script makes other bytes of the same file.
PAGE_SCRIPT_ID = hashlib.sha256(_TAG).hexdigest()[:8]

# What may stand after a tag's name, as a browser reads it: a quote only counts
# where a value begins. Possessive throughout, so nothing is read twice.
_ATTRIBUTES = (
    rb"""((?:[\s/]++|[^\s/>][^\s/>=]*+(?:\s*+=\s*+(?:"[^"]*+"|'[^']*+'|[^\s>"'][^\s>]*+)?+)?+)*+)>"""
)
_OPENING = re.compile(rb"<([a-z][^\s/>]*+)" + _ATTRIBUTES, re.IGNORECASE)
_MARK = re.compile(rb"<(?=[a-z])|<!--", re.IGNORECASE)
_ATTRIBUTE = re.compile(
    rb"""[\s/]++|([^\s/>][^\s/>=]*+)(?:\s*+=\s*+(?:"[^"]*+"|'[^']*+'|[^\s>"'][^\s>]*+)?+)?+"""
)
# What may stand before the first thing of the head, in this order.
_BLANK = rb"(?:\s++|<!--(?:(?!-->).)*+-->)*+"
_BEFORE_HEAD = re.compile(
    rb"(?:\xef\xbb\xbf)?" + _BLANK + rb"(?:<!doctype[^>]*+>)?"
    rb"(?:" + _BLANK + rb"<html(?=[\s/>])" + _ATTRIBUTES + rb")?"
    rb"(?:" + _BLANK + rb"<head(?=[\s/>])" + _ATTRIBUTES + rb")?",
    re.IGNORECASE | re.DOTALL,
)
#: Elements whose content is text up to their own end tag, whatever it looks like.
_TEXT_ONLY = frozenset({b"script", b"style", b"textarea", b"title", b"noscript", b"xmp", b"iframe", b"noembed",
                        b"noframes"})
_ENDS = {name: re.compile(rb"</" + name + rb"(?=[\s/>])", re.IGNORECASE) for name in _TEXT_ONLY}


def _names(attributes: bytes) -> set[bytes]:
    return {match[1].lower() for match in _ATTRIBUTE.finditer(attributes) if match[1]}


def _sources_of_scripts(html: bytes, at: int) -> list[int]:
    """From ``at`` on, where ``crossorigin`` belongs: right after each ``<script`` that loads a file and does not say it.

    Reads on only while the markup is sound. Past a comment, a tag or a script
    that never ends a browser finds no more tags either.
    """
    places: list[int] = []
    while mark := _MARK.search(html, at):
        if mark[0] == b"<!--":
            end = html.find(b"-->", mark.start() + 2)  # `<!-->` is a whole comment
            if end < 0:
                break
            at = end + 3
            continue
        tag = _OPENING.match(html, mark.start())
        if tag is None:
            break
        at, name = tag.end(), tag[1].lower()
        if name == b"script" and b"src" in (said := _names(tag[2])) and b"crossorigin" not in said:
            places.append(tag.end(1))
        if name in _TEXT_ONLY:
            end_tag = _ENDS[name].search(html, at)
            if end_tag is None:
                break
            at = end_tag.end()
    return places


def with_page_script(html: bytes) -> bytes:
    """A page's html as the live route sends it: the script first, its own scripts asked for openly."""
    start = _BEFORE_HEAD.match(html).end()
    out, at = [html[:start], _TAG], start
    for place in _sources_of_scripts(html, start):
        out += [html[at:place], b" crossorigin=anonymous"]
        at = place
    return b"".join([*out, html[at:]])


__all__ = ["PAGE_SCRIPT_ID", "with_page_script"]
