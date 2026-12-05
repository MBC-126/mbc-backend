"""Comparer le catalogue aux fichiers des routes Next.js du portail officiel."""
import argparse
import hashlib
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

CATALOGUE = Path(__file__).resolve().parents[1] / "references" / "catalogue.md"
ENTRY = re.compile(r"\]\(https://partenaires\.proconnect\.gouv\.fr(/docs[^)]*)\).*<!-- sha256:([a-f0-9]{64}) -->$")
PAGE_TYPES = {".md", ".mdx", ".tsx", ".jsx", ".js", ".ts"}


def routes(directory):
    pages = {}
    for file in sorted(directory.rglob("*")):
        if not file.is_file() or file.suffix not in PAGE_TYPES:
            continue
        path = file.relative_to(directory).with_suffix("")
        if path.name == "index":
            path = path.parent
        route = "/docs/" + path.as_posix() if path.parts else "/docs"
        if route in pages:
            raise ValueError(f"Deux fichiers pour la route {route}")
        pages[route] = file
    return pages


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("depot", type=Path, help="copie locale de proconnect-espace-partenaires")
    parser.add_argument("--lire", metavar="ROUTE", help="afficher une page intégrale de cette copie")
    args = parser.parse_args()
    directory = args.depot / "src/pages/docs"
    if not directory.is_dir():
        parser.error(f"Dossier de pages introuvable : {directory}")
    pages = routes(directory)
    if args.lire:
        route = urlsplit(args.lire).path.rstrip("/")
        if route not in pages:
            parser.error(f"Page absente de cette copie : {route}")
        sys.stdout.write(pages[route].read_text(encoding="utf-8"))
        return 0
    known = {}
    for line in CATALOGUE.read_text(encoding="utf-8").splitlines():
        if line.startswith("- "):
            m = ENTRY.search(line)
            if not m or m[1] in known:
                parser.error(f"Entrée de catalogue incorrecte ou en double : {line}")
            known[m[1]] = m[2]
    if not known:
        parser.error("Catalogue vide")
    changes = []
    for route in sorted(set(known) | set(pages)):
        if route not in pages:
            changes.append(f"Retirée   {route}")
        elif route not in known:
            changes.append(f"Nouvelle  {route}")
        elif hashlib.sha256(pages[route].read_bytes()).hexdigest() != known[route]:
            changes.append(f"Modifiée  {route}")
    if changes:
        print("\n".join(changes))
        return 1
    print(f"{len(pages)} pages vérifiées, contenu identique au catalogue.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
