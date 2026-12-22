"""Menjalankan demo UrbanLogix (HTML/CSS/JS statis) di dalam Streamlit."""
import base64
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


@st.cache_data
def build_page():
    html = read("index.html")
    html = re.sub(r"""<link[^>]*href=["']([^"']+\.css)["'][^>]*>""", inline_css, html)
    html = re.sub(r"""<script[^>]*src=["']([^"']+\.js)["'][^>]*>\s*</script>""", inline_js, html)
    # Foto dipakai dari HTML maupun JS, jadi diganti setelah semuanya digabung
    for image in (ROOT / "assets").glob("*.jpg"):
        html = html.replace(f"assets/{image.name}", data_uri(image))
    return html


st.set_page_config(page_title="UrbanLogix AI Demo", page_icon="🚚", layout="wide")
st.markdown(
    "<style>header, footer {display:none;} .block-container {padding:0;}</style>",
    unsafe_allow_html=True,
)
st.iframe(build_page(), height=780)
