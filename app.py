"""Menjalankan demo UrbanLogix (HTML/CSS/JS statis) di dalam Streamlit."""
import base64
import json
import mimetypes
import re
from pathlib import Path

import streamlit as st

ROOT = Path(__file__).parent


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


def data_uri(path):
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return f"data:{mime};base64,{base64.b64encode(path.read_bytes()).decode()}"


def inline_css(match):
    href = match.group(1)
    css = read(href)
    base = (ROOT / href).parent

    def embed(m):
        target = base / m.group(1)
        return f'url("{data_uri(target)}")' if target.is_file() else m.group(0)

    css = re.sub(r"""url\(\s*['"]?(?!data:)([^'")?#]+)['"]?\s*\)""", embed, css)
    return f"<style>\n{css}\n</style>"


def inline_js(match):
    js = read(match.group(1)).replace("</script", "<\\/script")
    return f"<script>\n{js}\n</script>"


def photo_script():
    """Mengganti src setiap <img> dengan isi foto, termasuk yang dibuat oleh JavaScript."""
    photos = {
        p.stem.lower(): data_uri(p)
        for p in ROOT.rglob("*")
        if p.name.lower().startswith("foto-")
        and p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}
    }
    return """<script>
(() => {
  const photos = %s;
  function fix(img) {
    const src = img.getAttribute("src") || "";
    if (src.startsWith("data:")) return;
    const name = src.split("/").pop().split("?")[0].replace(/\\.[a-z]+$/i, "").toLowerCase();
    if (photos[name]) img.src = photos[name];
  }
  const scan = () => document.querySelectorAll("img").forEach(fix);
  new MutationObserver(scan).observe(document.documentElement,
    { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
  scan();
})();
</script>""" % json.dumps(photos)


@st.cache_data
def build_page():
    html = read("index.html")
    html = re.sub(r"""<link[^>]*href=["']([^"']+\.css)["'][^>]*>""", inline_css, html)
    html = re.sub(r"""<script[^>]*src=["']([^"']+\.js)["'][^>]*>\s*</script>""", inline_js, html)
    return html + photo_script()


st.set_page_config(page_title="UrbanLogix AI Demo", page_icon="🚚", layout="wide")
st.markdown(
    "<style>header, footer {display:none;} .block-container {padding:0;}</style>",
    unsafe_allow_html=True,
)
st.iframe(build_page(), height=780)
