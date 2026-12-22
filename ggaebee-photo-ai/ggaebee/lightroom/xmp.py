"""XMP 프리셋과 사진별 편집 메타데이터.

두 가지는 서로 다른 파일이다.
* 프리셋(preset): 이름·그룹·UUID가 있고, 라이트룸의 '프리셋 가져오기'로 등록한다.
  어느 사진에나 쓸 수 있지만 사진에 자동으로 붙지는 않는다.
* 편집 메타데이터(edit): 특정 사진 한 장의 보정 상태. 파일 안(JPG/PNG/DNG)이나
  옆 파일(RAW의 .xmp)에 들어가고, 라이트룸이 사진을 가져올 때 읽는다.
"""

from __future__ import annotations

import re
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

from defusedxml.ElementTree import fromstring as safe_fromstring

from ..params import BY_KEY, CURVES, LINEAR_CURVE, params_for, sanitize

CRS = "http://ns.adobe.com/camera-raw-settings/1.0/"
RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
X = "adobe:ns:meta/"
XMP = "http://ns.adobe.com/xap/1.0/"
PS = "http://ns.adobe.com/photoshop/1.0/"
XML = "http://www.w3.org/XML/1998/namespace"
for _p, _u in {
    "crs": CRS, "rdf": RDF, "x": X, "xmp": XMP, "photoshop": PS,
    "dc": "http://purl.org/dc/elements/1.1/", "tiff": "http://ns.adobe.com/tiff/1.0/",
    "exif": "http://ns.adobe.com/exif/1.0/", "aux": "http://ns.adobe.com/exif/1.0/aux/",
    "xmpMM": "http://ns.adobe.com/xap/1.0/mm/", "lr": "http://ns.adobe.com/lightroom/1.0/",
    "stEvt": "http://ns.adobe.com/xap/1.0/sType/ResourceEvent#",
    "stRef": "http://ns.adobe.com/xap/1.0/sType/ResourceRef#",
    "xmpNote": "http://ns.adobe.com/xmp/note/",
}.items():
    ET.register_namespace(_p, _u)

# 색상 그레이딩까지 들어간 첫 버전대. 최신 라이트룸은 예전 버전 값을 그대로 읽지만,
# 반대로 너무 높은 버전을 쓰면 구버전에서 경고가 나기 때문에 필요한 만큼만 쓴다.
CRS_VERSION = "13.0"
PROCESS_VERSION = "11.0"
_WB_KEYS = {"Temperature", "Tint", "IncrementalTemperature", "IncrementalTint"}


def _q(ns: str, name: str) -> str:
    return f"{{{ns}}}{name}"


def _format(key: str, value: float) -> str:
    p = BY_KEY[key]
    body = f"{abs(value):.{p.decimals}f}" if p.decimals else str(abs(int(round(value))))
    zero = float(body) == 0
    if value < 0 and not zero:
        return "-" + body
    return ("+" if p.signed and not zero else "") + body


def _settings(values: dict, is_raw: bool, *, skip: set[str] = frozenset()) -> dict[str, str]:
    values = sanitize(values, is_raw)
    out = {}
    for p in params_for(is_raw):
        if p.key in values and p.key not in skip:
            out[p.key] = _format(p.key, values[p.key])
    if not skip & _WB_KEYS and any(k in values for k in _WB_KEYS):
        out["WhiteBalance"] = "Custom"
    if values.get("LensProfileEnable"):
        out["LensProfileSetup"] = "LensDefaults"
    return out


def _add_settings(desc: ET.Element, values: dict, is_raw: bool, skip: set[str] = frozenset()) -> None:
    for k, v in _settings(values, is_raw, skip=skip).items():
        desc.set(_q(CRS, k), v)
    curves = {k: values.get(k, LINEAR_CURVE) for k in CURVES}
    custom = any(any(x != y for x, y in c) for c in curves.values())
    desc.set(_q(CRS, "ToneCurveName2012"), "Custom" if custom else "Linear")
    for key, pts in curves.items():
        seq = ET.SubElement(ET.SubElement(desc, _q(CRS, key)), _q(RDF, "Seq"))
        for x, y in pts:
            ET.SubElement(seq, _q(RDF, "li")).text = f"{int(round(x))}, {int(round(y))}"


def _alt(parent: ET.Element, name: str, text: str) -> None:
    alt = ET.SubElement(ET.SubElement(parent, _q(CRS, name)), _q(RDF, "Alt"))
    li = ET.SubElement(alt, _q(RDF, "li"))
    li.set(_q(XML, "lang"), "x-default")
    li.text = text


def _new_doc() -> tuple[ET.Element, ET.Element]:
    root = ET.Element(_q(X, "xmpmeta"))
    root.set(_q(X, "xmptk"), "GGAEBEE PHOTO AI")
    rdf = ET.SubElement(root, _q(RDF, "RDF"))
    return root, rdf


def _dump(root: ET.Element) -> str:
    ET.indent(root, " ")
    return ET.tostring(root, encoding="unicode")


def clean_name(text: str, fallback: str = "GGAEBEE") -> str:
    """XML에 넣을 수 없는 제어 문자를 지운다."""
    return re.sub(r"[\x00-\x1f\x7f\ufffe\uffff]", " ", str(text)).strip()[:120] or fallback


def build_preset(values: dict, name: str, group: str, *, is_raw: bool, include_wb: bool = True,
                 include_exposure: bool = True, preset_uuid: str | None = None) -> str:
    """'프리셋 가져오기'용 XMP.

    여러 사진에 두루 쓰는 프리셋은 화이트밸런스와 노출을 빼는 게 안전하다. 두 값은
    사진마다 달라야 하고, 특히 색온도는 RAW(K)와 JPG(상대값)의 단위가 다르다.
    """
    skip = set()
    if not include_wb:
        skip |= _WB_KEYS
    if not include_exposure:
        skip.add("Exposure2012")
    root, rdf = _new_doc()
    d = ET.SubElement(rdf, _q(RDF, "Description"))
    d.set(_q(RDF, "about"), "")
    head = {
        "PresetType": "Normal", "Cluster": "",
        "UUID": (preset_uuid or uuid.uuid4().hex).replace("-", "").upper(),
        "SupportsAmount": "True", "SupportsColor": "True", "SupportsMonochrome": "True",
        "SupportsHighDynamicRange": "True", "SupportsNormalDynamicRange": "True",
        "SupportsSceneReferred": "True", "SupportsOutputReferred": "True",
        "CameraModelRestriction": "", "Copyright": "", "ContactInfo": "",
        "Version": CRS_VERSION, "ProcessVersion": PROCESS_VERSION,
    }
    for k, v in head.items():
        d.set(_q(CRS, k), v)
    _alt(d, "Name", clean_name(name))
    _alt(d, "ShortName", "")
    _alt(d, "SortName", "")
    _alt(d, "Group", clean_name(group))
    _alt(d, "Description", "")
    _add_settings(d, values, is_raw, skip)
    d.set(_q(CRS, "HasSettings"), "True")
    return _dump(root)


def _parse_existing(packet: str | bytes | None) -> ET.Element | None:
    if not packet:
        return None
    if isinstance(packet, bytes):
        packet = packet.decode("utf-8", "replace")
    m = re.search(r"<(?:\w+:)?xmpmeta\b.*</(?:\w+:)?xmpmeta>|<(?:\w+:)?RDF\b.*</(?:\w+:)?RDF>", packet, re.S)
    if not m:
        return None
    try:
        el = safe_fromstring(m.group(0))
    except Exception:
        return None
    if el.tag == _q(RDF, "RDF"):
        root = ET.Element(_q(X, "xmpmeta"))
        root.append(el)
        return root
    return el if el.find(_q(RDF, "RDF")) is not None else None


def build_edit(values: dict, *, is_raw: bool, existing: str | bytes | None = None,
               raw_file_name: str | None = None, sidecar_ext: str | None = None,
               as_shot_wb: bool = False) -> str:
    """사진 한 장의 편집 상태. 기존 XMP의 별점·키워드 등은 지키고 보정값만 바꾼다.

    as_shot_wb: 화이트밸런스를 바꾸지 않은 RAW. 우리가 계산한 숫자 대신 "촬영 당시 설정"으로 둔다.
    """
    root = _parse_existing(existing)
    if root is None:
        root, rdf = _new_doc()
    else:
        rdf = root.find(_q(RDF, "RDF"))
        for d in rdf.findall(_q(RDF, "Description")):
            for a in [a for a in d.attrib if a.startswith(f"{{{CRS}}}") or a == _q(XMP, "MetadataDate")]:
                del d.attrib[a]
            for c in [c for c in d if c.tag.startswith(f"{{{CRS}}}") or c.tag == _q(XMP, "MetadataDate")]:
                d.remove(c)
            if len(d) == 0 and set(d.attrib) <= {_q(RDF, "about")}:
                rdf.remove(d)
    d = ET.SubElement(rdf, _q(RDF, "Description"))
    others = [e.get(_q(RDF, "about")) for e in rdf.findall(_q(RDF, "Description"))]
    d.set(_q(RDF, "about"), next((o for o in others if o), ""))
    d.set(_q(XMP, "MetadataDate"), datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    if sidecar_ext:
        d.set(_q(PS, "SidecarForExtension"), sidecar_ext.lstrip(".").upper())
    d.set(_q(CRS, "Version"), CRS_VERSION)
    d.set(_q(CRS, "ProcessVersion"), PROCESS_VERSION)
    if raw_file_name:
        d.set(_q(CRS, "RawFileName"), clean_name(raw_file_name))
    _add_settings(d, values, is_raw, _WB_KEYS if as_shot_wb else frozenset())
    if as_shot_wb:
        d.set(_q(CRS, "WhiteBalance"), "As Shot")
    d.set(_q(CRS, "HasSettings"), "True")
    # False = "이 보정은 아직 픽셀에 적용되지 않았다". True면 라이트룸이 무시한다.
    d.set(_q(CRS, "AlreadyApplied"), "False")
    return _dump(root)


def read_settings(packet: str | bytes) -> dict:
    """XMP에서 우리가 다루는 보정값과 프리셋 정보를 읽는다."""
    root = _parse_existing(packet)
    if root is None:
        raise ValueError("XMP 형식이 아니에요")
    raw: dict = {}
    look = ""
    # 맨 위 설명만 읽는다. 프로필(Look)이나 마스크 안에도 같은 이름의 값이 들어 있어서 섞이면 안 된다
    for d in root.findall(f"{_q(RDF, 'RDF')}/{_q(RDF, 'Description')}"):
        for k, v in d.attrib.items():
            if k.startswith(f"{{{CRS}}}"):
                raw[k.split("}")[1]] = v
        for c in d:
            if not c.tag.startswith(f"{{{CRS}}}"):
                continue
            key, seq = c.tag.split("}")[1], c.find(_q(RDF, "Seq"))
            if key == "Look":
                inner = c.find(_q(RDF, "Description"))
                at = c if inner is None else inner
                look = at.get(_q(CRS, "Name")) or at.findtext(_q(CRS, "Name")) or ""
                continue
            if seq is not None:
                raw[key] = [li.text or "" for li in seq]
            else:
                li = c.find(f"{_q(RDF, 'Alt')}/{_q(RDF, 'li')}")
                raw[key] = (li.text if li is not None else c.text) or ""
    values: dict = {}
    for k, v in raw.items():
        try:
            if k in CURVES and isinstance(v, list):
                values[k] = [[int(float(n)) for n in p.split(",")] for p in v]
            elif k in BY_KEY and isinstance(v, str):
                values[k] = {"True": 1.0, "False": 0.0}[v] if v in ("True", "False") else float(v)
        except ValueError:
            continue
    return {"values": values, "raw": raw, "is_preset": raw.get("PresetType") is not None, "look": look}


def validate(packet: str, *, kind: str, is_raw: bool) -> list[str]:
    """내보내기 직전 검사. 문제가 있으면 한국어 목록을 돌려준다(없으면 빈 목록).

    파일 구조가 맞는지 보는 검사이며, 실제 라이트룸에서 열리는지는 별도의
    테스트 키트로 확인한다.
    """
    try:
        data = read_settings(packet)
    except Exception as e:
        return [f"XML로 읽을 수 없어요: {e}"]
    raw, errs = data["raw"], []
    if raw.get("HasSettings") != "True":
        errs.append("HasSettings 표시가 없어요")
    for k in ("Version", "ProcessVersion"):
        if not re.fullmatch(r"\d+\.\d+", raw.get(k, "")):
            errs.append(f"{k} 값이 없어요")
    if kind == "preset":
        if not re.fullmatch(r"[0-9A-F]{32}", raw.get("UUID", "")):
            errs.append("UUID 형식이 달라요")
        errs += [f"{k} 항목이 비어 있어요" for k in ("Name", "Group") if not raw.get(k)]
        if raw.get("PresetType") != "Normal":
            errs.append("PresetType이 없어요")
    else:
        if data["is_preset"]:
            errs.append("편집 메타데이터에 프리셋 정보가 섞였어요")
        if raw.get("AlreadyApplied") != "False":
            errs.append("이미 적용된 보정으로 표시돼 있어요")
    wrong = {"IncrementalTemperature", "IncrementalTint"} if is_raw else {"Temperature", "Tint"}
    if wrong & set(raw):
        errs.append("파일 유형(RAW/JPG)에 맞지 않는 색온도 단위예요")
    for k, v in data["values"].items():
        if k in CURVES:
            xs = [p[0] for p in v]
            if xs != sorted(set(xs)) or any(not 0 <= n <= 255 for p in v for n in p):
                errs.append(f"톤 커브 좌표가 잘못됐어요: {k}")
        elif not BY_KEY[k].lo <= v <= BY_KEY[k].hi:
            errs.append(f"{BY_KEY[k].label} 값이 범위를 벗어났어요: {v}")
    return errs


def packet_bytes(xml: str, padding: int = 2048) -> bytes:
    """파일 안에 심을 때 쓰는 표준 XMP 패킷(앞뒤 표식과 여유 공간 포함)."""
    pad = (" " * 99 + "\n") * (padding // 100)
    return ("<?xpacket begin=\"\ufeff\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n" + xml + "\n" + pad + "<?xpacket end=\"w\"?>").encode("utf-8")
