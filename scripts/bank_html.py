"""Turn a College Board question (the question bank's JSON) into a record in
this database's format. Reading and Writing only.

Formatting follows the existing questions:
  * notes: intro, blank line, one "• " line per note
  * paired texts: "Text 1" / passage / "Text 2" / passage, blank lines between
  * quoted passages: attribution sentence, blank line, then the passage as one
    paragraph (poems keep one line per verse)
  * underlines as <u>…</u>; charts and tables become a cropped image
"""
import html
import re
from html.parser import HTMLParser

SKILLS = {  # bank skill code -> (category, skill, skill_code, domain, domain_code)
    "WIC": ("Vocab", "Words in Context", "WIC", "Craft and Structure", "CAS"),
    "TSP": ("Functions", "Text Structure and Purpose", "TSP", "Craft and Structure", "CAS"),
    "CTC": ("Cross-Text", "Cross-Text Connections", "XTEXT", "Craft and Structure", "CAS"),
    "CID": ("Main Idea", "Central Ideas and Details", "CID", "Information and Ideas", "INI"),
    "INF": ("Inferences", "Inferences", "INFER", "Information and Ideas", "INI"),
    "COE": ("Textual Evidence", "Command of Evidence (Textual)", "COE", "Information and Ideas", "INI"),
    "TRA": ("Transitions", "Transitions", "TRANS", "Expression of Ideas", "EOI"),
    "SYN": ("Notes", "Rhetorical Synthesis", "RSYN", "Expression of Ideas", "EOI"),
    "BOU": ("Grammar", "Boundaries", "BOUND", "Standard English Conventions", "SEC"),
    "FSS": ("Grammar", "Form, Structure, and Sense", "FSS", "Standard English Conventions", "SEC"),
}
DIFFICULTY = {"E": ("Easy", 1), "M": ("Medium", 2), "H": ("Hard", 3)}
SUP = dict(zip("0123456789+-−()n", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁽⁾ⁿ"))
SUB = dict(zip("0123456789+-−()", "₀₁₂₃₄₅₆₇₈₉₊₋₋₍₎"))
VOID = {"br", "img", "hr", "input", "meta", "col", "wbr"}


class Node:
    def __init__(self, tag, attrs=(), parent=None):
        self.tag, self.attrs, self.parent, self.kids = tag, dict(attrs), parent, []

    def has_class(self, name):
        return name in (self.attrs.get("class") or "").split()


class Tree(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.root = self.here = Node("root")
        self.feed(source or "")
        self.close()

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs, self.here)
        self.here.kids.append(node)
        if tag not in VOID:
            self.here = node

    def handle_startendtag(self, tag, attrs):
        self.here.kids.append(Node(tag, attrs, self.here))

    def handle_endtag(self, tag):
        node = self.here
        while node.parent and node.tag != tag:
            node = node.parent
        if node.parent:
            self.here = node.parent

    def handle_data(self, data):
        self.here.kids.append(data)


def is_figure(node):
    return node.tag in ("figure", "table", "svg", "img")


def inline(node):
    """Visible text of a node; <br> becomes a newline."""
    if isinstance(node, str):
        return re.sub(r"[ \t\r\n]+", " ", node)
    if node.has_class("sr-only") or node.tag in ("style", "script") or is_figure(node):
        return ""
    if node.tag == "br":
        return "\n"
    text = "".join(inline(k) for k in node.kids)
    if node.tag in ("sup", "sub"):
        table = SUP if node.tag == "sup" else SUB
        if text and all(c in table for c in text):
            return "".join(table[c] for c in text)
    if node.tag in ("p", "li", "div"):
        return text + " "
    underlined = node.tag == "u" or "underline" in (node.attrs.get("style") or "")
    if underlined and text.strip():
        lead = text[: len(text) - len(text.lstrip())]
        trail = text[len(text.rstrip()):]
        return f"{lead}<u>{text.strip()}</u>{trail}"
    return text


def tidy(text):
    text = text.replace("\xa0", " ").replace("\u200b", "").replace("\xad", "")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return text.replace("</u> <u>", " ").replace("</u><u>", "").strip()


def plain(source):
    return tidy(inline(Tree(source).root)).replace("\n", " ")


def blocks(node, poem=False):
    """Flatten a passage into (kind, text) pieces in reading order."""
    poem = poem or "padding-left" in (node.attrs.get("style") or "")
    for kid in node.kids:
        if isinstance(kid, str):
            if kid.strip():
                yield "para", tidy(inline(kid))
            continue
        if kid.has_class("sr-only"):
            continue
        if is_figure(kid):
            yield "figure", kid
        elif kid.tag in ("ul", "ol"):
            items = [tidy(inline(li)) for li in kid.kids if not isinstance(li, str) and li.tag == "li"]
            yield "list", [i for i in items if i]
        elif kid.tag == "blockquote":
            yield from blocks(kid, poem or kid.has_class("dap_poemexcerpt"))
        elif kid.tag in ("div", "section") or any(not isinstance(k, str) and (is_figure(k) or k.tag in ("p", "ul", "div", "blockquote")) for k in kid.kids):
            yield from blocks(kid, poem)
        else:
            text = tidy(inline(kid))
            if not text:
                if kid.tag == "p":
                    yield "gap", ""
                continue
            if "©" in text and re.match(r"^(?:<u>)?(?:Translation )?©", text):
                yield "copyright", text.replace("\n", " ")
            elif re.fullmatch(r"(?:<u>)?Text [12](?:</u>)?", text):
                yield "label", re.sub(r"</?u>", "", text)
            else:
                indented = "padding-left" in (kid.attrs.get("style") or "")
                kind = "verse" if poem or "\n" in text or indented else "para"
                yield kind, text


def mark_verse(pieces):
    """Poetry and play scripts often arrive as one short paragraph per line."""
    pieces = list(pieces)
    i = 0
    while i < len(pieces):
        j = i
        while j < len(pieces) and pieces[j][0] in ("para", "verse", "gap"):
            j += 1
        lines = [(n, pieces[n][1]) for n in range(i, j) if pieces[n][0] != "gap"]
        if lines and lines[0][1].startswith("The following text"):
            lines = lines[1:]
        speakers = sum(bool(re.match(r"[A-Z][A-Z .’']+:", t)) for _, t in lines)
        short = len(lines) >= 4 and sum(len(t) for _, t in lines) / len(lines) < 75
        if lines and (short or speakers >= 2):
            for n, text in lines:
                pieces[n] = ("verse", text)
        i = j + 1
    return pieces


def separate_intro_attribution(stem, quoted=False):
    """Same rule as parse_category.py: break after the citation sentence.
    quoted: a passage follows the introduction, so break even if it is short."""
    if not re.match(r"^The following texts? (is|are)\b", stem):
        return stem
    first = stem.split("\n\n")[0]
    if len(first) < 300 and not quoted:
        return stem
    skip = {"mr", "mrs", "ms", "dr", "st", "jr", "sr", "vs", "etc", "al", "mme", "mmes", "messrs",
            "ph", "no", "vol", "ed", "eds", "trans", "rev", "gen", "lt", "col", "capt", "sgt", "prof"}
    for m in re.finditer(r"([.!?])([\"'’”)]*)\s+(?=[A-Z])", first):
        word = re.search(r"([A-Za-z]+)$", first[: m.start(1)])
        if word and (len(word.group(1)) == 1 or word.group(1).lower() in skip):
            continue
        return stem[: m.end(2)] + "\n\n" + stem[m.end():]
    return stem


def stem_and_figures(stimulus):
    pieces = list(blocks(Tree(stimulus).root))
    figures = [v for k, v in pieces if k == "figure"]
    pieces = mark_verse(pieces)
    out, run, run_kind = [], [], None

    def flush():
        if run:
            while run and not run[-1]:
                run.pop()
            out.append((run_kind, ("\n" if run_kind == "verse" else " ").join(run)))
            run.clear()

    for kind, value in pieces:
        if kind == "figure":
            continue
        if kind == "gap":
            if run_kind == "verse" and run:
                run.append("")
            continue
        if kind in ("para", "verse"):
            if kind != run_kind:
                flush()
            run_kind = kind
            run.append(value)
            continue
        flush()
        run_kind = None
        if kind == "list":
            out.append(("list", "\n".join("• " + i for i in value)))
        else:
            out.append((kind, value))
    flush()

    stem, previous = "", None
    for kind, text in out:
        if not stem:
            stem = text
        elif kind == "copyright":
            stem += ("\n" if previous == "verse" else " ") + text
        elif kind == "list":
            stem += " \n\n" + text
        else:
            stem += "\n\n" + text
        previous = kind
    if out and out[0][0] == "para" and not any(k == "label" for k, _ in out):
        # "The following text is ..." citations read as their own paragraph;
        # a following prose passage joins the context sentences before it.
        quoted = len(out) > 1 and out[1][0] == "para"
        if quoted:
            stem = " ".join(t for _, t in out)
        if len(out) == 1 or out[1][0] in ("para", "copyright"):
            stem = separate_intro_attribution(stem, quoted)
    return stem, figures


def rationale_by_choice(full):
    found = list(re.finditer(r"Choice ([A-D]) is (?:the best answer|correct|incorrect)\.?", full))
    result = {}
    for i, m in enumerate(found):
        end = found[i + 1].start() if i + 1 < len(found) else len(full)
        result.setdefault(m.group(1), full[m.start():end].strip())
    return result


def record(meta, content):
    """meta: a row of the bank's question list; content: its get-question JSON."""
    code = meta["skill_cd"]
    category, skill, skill_code, domain, domain_code = SKILLS[code]
    stem, figures = stem_and_figures(content.get("stimulus"))
    if code == "COE" and figures:
        category, skill = "Quantitative Evidence", "Command of Evidence (Quantitative)"
    choices = {letter: plain(option["content"]) for letter, option in zip("ABCD", content["answerOptions"])}
    rationale = tidy(" ".join(plain(p) for p in re.split(r"(?<=</p>)", content.get("rationale") or "") if p.strip()))
    label, level = DIFFICULTY[meta["difficulty"]]
    return {
        "category": category, "assessment": "SAT", "test": "Reading and Writing",
        "domain": domain, "domain_code": domain_code, "skill": skill, "skill_code": skill_code,
        "difficulty_label": label, "difficulty": level,
        "stem": stem, "prompt": plain(content["stem"]), "choices": choices,
        "correct_answer": content["correct_answer"][0].strip(),
        "rationale_full": rationale, "rationale_by_choice": rationale_by_choice(rationale),
        "is_mc": True,
    }, figures
