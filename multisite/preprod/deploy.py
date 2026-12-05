"""Prepare or deploy the isolated Clever Cloud staging image using a fresh Git tree."""
import argparse
import getpass
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
TARGET = "git+ssh://git@push-n3-par-clevercloud-customers.services.clever-cloud.com/app_cab76311-7860-480f-b5dd-d825f638108a.git"
STAGING = Path("multisite/preprod")
STAGING_HOST = "app-cab76311-7860-480f-b5dd-d825f638108a.cleverapps.io"
PILOT_FILES = ("api.cjs", "auth.cjs", "store.cjs", "deliver.cjs", "directory.cjs", "services.cjs", "bookings.cjs", "equipment.cjs", "moderation.cjs", "community.cjs", "messages.cjs", "records.cjs", "assistant.cjs", "content.cjs", "menus.cjs", "publications.cjs", "provision.cjs", "import-catalog.cjs",
               "schema.sql", "import-menus.sql", "web/index.html", "web/portal.css", "web/portal.js", "web/icons.js", "web/logo.png")


def assemble(destination):
    tracked = subprocess.check_output(
        ["git", "ls-files", "-z", "--", "config", "src", "types", "database/migrations"], cwd=ROOT
    ).decode().split("\0")
    paths = {Path(p) for p in tracked if p}
    paths.update(Path(p) for p in (
        "package.json", "package-lock.json", "tsconfig.json", "src/middlewares/multisite.ts",
        "src/middlewares/multisite-auth-log.ts", "src/middlewares/preprod-routes.ts"
    ))
    paths.update(Path("multisite") / name for name in PILOT_FILES)
    # The visual editor ships as its static build only (sources and node_modules stay out).
    paths.update(f.relative_to(ROOT) for f in (ROOT / "multisite/web/cms").rglob("*") if f.is_file())
    paths.update(STAGING / name for name in ("start.sh", "accounts.cjs", "examples.cjs"))
    for relative in sorted(paths):
        src = ROOT / relative
        if src.is_symlink() or not src.is_file():
            raise ValueError(f"Source de recette invalide : {relative}")
        out = destination / relative
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, out)
    shutil.copyfile(ROOT / STAGING / "Dockerfile", destination / "Dockerfile")


def prepare_image(destination):
    # Type-check before publishing. Only portable output and runtime inputs enter the Docker context.
    if destination.exists():
        raise SystemExit(f"Choisir un nouveau dossier : {destination}")
    with tempfile.TemporaryDirectory(prefix="mbc-typescript-") as tmp:
        source = Path(tmp)
        assemble(source)
        subprocess.run(["npm", "ci", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
                       cwd=source, check=True)
        subprocess.run(["node", "node_modules/typescript/bin/tsc", "--project", "tsconfig.json",
                        "--incremental", "false"], cwd=source, check=True)
        destination.mkdir(parents=True, exist_ok=False)
        for name in ("Dockerfile", "package.json", "package-lock.json"):
            shutil.copyfile(source / name, destination / name)
        for name in ("dist", "multisite"):
            shutil.copytree(source / name, destination / name)


def renew_test_secrets():
    profiles = {"test-mobile": ["recette-b"], "test-membre": ["recette-a"], "test-nouveau": []}
    accounts = [{"username": name, "sites": sites, "password": secrets.token_urlsafe(32)}
                for name, sites in profiles.items()]
    values = {"MBC_PREPROD_ACCOUNTS": json.dumps(accounts), "TRANSFER_TOKEN_SALT": secrets.token_hex(32)}
    updated = subprocess.run(["clever", "env", "import-vars", ",".join(values),
                              "--app", "app_cab76311-7860-480f-b5dd-d825f638108a"],
                             env={**os.environ, **values}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if updated.returncode:
        raise SystemExit("Mise à jour des deux variables de recette non confirmée. Vérifier la connexion Clever CLI.")
    print("Variables des comptes et du sel de transfert mises à jour sur la recette.")


def publish(directory, renew=False):
    # Fetch only the dedicated target. No source-repository history enters this checkout.
    def git(*args, check=True, timeout=None):
        return subprocess.run(["git", *args], cwd=directory, check=check, timeout=timeout,
                              env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})

    git("init", "-q", "-b", "master")
    try:
        remote = git("ls-remote", "--exit-code", TARGET, "refs/heads/master", check=False, timeout=30)
    except subprocess.TimeoutExpired:
        raise SystemExit("Le dépôt de recette ne répond pas. Vérifier le réseau et l’accès SSH Clever.")
    if remote.returncode == 0:
        git("fetch", "--quiet", "--depth=1", TARGET, "refs/heads/master")
        git("reset", "--soft", "FETCH_HEAD")
    elif remote.returncode != 2:
        raise SystemExit("La cible Git de préproduction est inaccessible.")
    git("add", "--all", "--force", ".")
    diff = git("diff", "--cached", "--quiet", check=False)
    if diff.returncode == 0:
        if renew:
            renew_test_secrets()
            print("Redémarrer la préproduction pour appliquer les variables.")
        print("Cette version figure déjà sur la branche de recette.")
        return
    if diff.returncode != 1:
        raise SystemExit(diff.returncode)
    git("-c", "user.name=MBC préproduction", "-c", "user.email=recette@localhost",
        "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Déployer le pilote multisite")
    if renew:
        renew_test_secrets()
    git("push", TARGET, "HEAD:refs/heads/master")


def check_staging():
    # HTTPSConnection sends each request to the pinned staging hostname without following redirects.
    checks = (
        ("/api/health", 200, lambda body: json.loads(body).get("status") == "healthy"),
        ("/multisite/", 200, lambda body: b'src="/multisite/portal.js"' in body),
        ("/multisite/me", 401, lambda body: isinstance(json.loads(body).get("error"), str)),
    )
    for path, expected_status, valid_body in checks:
        connection = http.client.HTTPSConnection(STAGING_HOST, timeout=12)
        try:
            connection.request("GET", path)
            response = connection.getresponse()
            body = response.read(65537)
            if response.status != expected_status:
                raise SystemExit(f"{path} a répondu HTTP {response.status} (attendu {expected_status}).")
            if len(body) > 65536 or not valid_body(body):
                raise SystemExit(f"Réponse inattendue sur {path}.")
            print(f"{path}  HTTP {response.status}")
        except (OSError, http.client.HTTPException) as error:
            raise SystemExit(f"Connexion à la recette indisponible pour {path} : {error}") from None
        except (ValueError, AttributeError) as error:
            raise SystemExit(f"Format de réponse inattendu sur {path}.") from error
        finally:
            connection.close()


def check_account(username):
    if not username.startswith("test-") or not username.isascii() or not username.replace("-", "").isalnum():
        raise SystemExit("Utiliser un identifiant test- de la recette.")
    password = getpass.getpass("Mot de passe de recette (saisie masquée) : ")
    if not password:
        raise SystemExit("Mot de passe de recette requis.")
    connection = http.client.HTTPSConnection(STAGING_HOST, timeout=15)
    try:
        connection.request("POST", "/api/auth/local", json.dumps({"identifier": username, "password": password}),
                           {"Content-Type": "application/json"})
        response = connection.getresponse()
        data = json.loads(response.read(65537))
        if response.status != 200:
            reasons = {
                "Invalid identifier or password": "identifiant ou mot de passe refusé",
                "This provider is disabled": "connexion locale désactivée",
                "Your account email is not confirmed": "compte à confirmer",
                "Your account has been blocked by an administrator": "compte bloqué",
            }
            error = data.get("error") if isinstance(data, dict) else None
            reason = reasons.get(error.get("message")) if isinstance(error, dict) else None
            raise SystemExit(f"Connexion HTTP {response.status} ({reason or 'réponse non reconnue'}).")
        token = data.get("jwt")
        if not isinstance(token, str) or not token:
            raise SystemExit("La connexion ne contient pas de session de recette.")
        connection.request("GET", "/multisite/me", headers={"Authorization": "Bearer " + token})
        response = connection.getresponse()
        data = json.loads(response.read(65537))
        if response.status != 200:
            raise SystemExit(f"Connexion réussie, lecture des affectations HTTP {response.status}.")
        codes = [site["code"] for site in data["sites"]]
        print("Affectations :", ", ".join(codes) or "aucune")
        if "openSites" in data:
            print("Consultation ouverte :", ", ".join(s["code"] for s in data["openSites"]) or "aucune")
    except (OSError, http.client.HTTPException) as error:
        raise SystemExit(f"Connexion à la recette indisponible : {error}") from None
    except (ValueError, KeyError, TypeError, AttributeError):
        raise SystemExit("Réponse de recette inattendue.") from None
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    operations = parser.add_subparsers(dest="mode", required=True)
    prepare = operations.add_parser("prepare")
    prepare.add_argument("directory", type=Path, help="nouveau dossier pour contrôler le contenu")
    deploy = operations.add_parser("deploy")
    deploy.add_argument("--renew-test-secrets", action="store_true",
                        help="renouveler les trois mots de passe de recette et le sel de transfert avant le déploiement")
    operations.add_parser("verify", help="contrôler le backend de recette après le déploiement")
    account = operations.add_parser("verify-account", help="tester la connexion mobile et lire les affectations")
    account.add_argument("username")
    args = parser.parse_args()
    if args.mode == "verify":
        check_staging()
        return
    if args.mode == "verify-account":
        check_account(args.username)
        return
    if args.mode == "prepare":
        prepare_image(args.directory)
        return
    with tempfile.TemporaryDirectory(prefix="mbc-preprod-") as tmp:
        directory = Path(tmp) / "image"
        prepare_image(directory)
        publish(directory, renew=args.renew_test_secrets)


if __name__ == "__main__":
    main()
