"""Build the offline search index from MDBG's CC-CEDICT UTF-8 .txt.gz export."""
import gzip
import json
import re
import sys
from pathlib import Path

output = Path(__file__).resolve().parents[1] / "src/main/data/colloquial.json"
register = re.compile(r"\([^()]*\b(?:slang|vulgar|colloquial|coll\.|informal|derog\.)[^()]*\)", re.I)
english = re.compile(r"[a-zA-Z][a-zA-Z '’-]{0,55}")
rows = []
with gzip.open(sys.argv[1], "rt", encoding="utf-8-sig") as source:
    for line in source:
        if line.startswith("#! date="):
            edition = line.strip().partition("=")[2]
        entry = re.match(r"^(\S+) (\S+) \[.*?\] /(.+)/\s*$", line)
        if not entry:
            continue
        traditional, simplified, senses = entry.groups()
        if "□" in traditional or "□" in simplified:
            continue
        for sense in senses.split("/"):
            if not register.search(sense):
                continue
            bare = re.sub(r"\([^()]*\)", "", sense).strip()
            terms = [term.strip().removeprefix("to ") for term in bare.split(";")]
            terms = [term for term in terms if english.fullmatch(term) and len(term.split()) <= 6
                     and not re.search(r"\b(?:sb|sth)\b", term)]
            if not terms:
                continue
            # Keep an explicit same-sense gloss for translation to third languages.
            gloss = re.search(r"\bslang for ([A-Za-z '’-]+)\)", sense, re.I)
            # The dictionary sometimes cites the common spelling of a written pun.
            base = re.search(r"\(pun on ([\u3400-\u9fff]+)\[", sense)
            chinese = list(dict.fromkeys([base[1], simplified] if base else [simplified]))
            rows.append([traditional, chinese, terms, gloss[1] if gloss else ""])

output.parent.mkdir(parents=True, exist_ok=True)
with output.open("w", encoding="utf-8", newline="\n") as dest:
    dest.write('{"source":"CC-CEDICT contributors / MDBG; based on CEDICT © 1997, 1998 Paul Andrew Denisowski",\n')
    dest.write('"url":"https://www.mdbg.net/chinese/dictionary?page=cc-cedict",\n')
    dest.write('"license":"https://creativecommons.org/licenses/by-sa/4.0/",\n')
    dest.write(f'"edition":"{edition}",\n"rows":[\n')
    dest.write(",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows))
    dest.write("\n]}\n")
print(f"Indexed {len(rows)} labeled senses from {edition}")
