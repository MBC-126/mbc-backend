"""Prepare an isolated Expo checkout for local mobile staging builds."""
import argparse
import json
from pathlib import Path
import shutil
import tempfile

WORKSPACE = Path(__file__).resolve().parents[3]
PROJECTS = {"ios": "MaBaseConnecteeClean", "android": "ANDROID-MaBaseConnecteeClean"}
ORIGIN = "https://app-cab76311-7860-480f-b5dd-d825f638108a.cleverapps.io"


def prepare(platform, destination):
    source = WORKSPACE / PROJECTS[platform]
    # Both generated native directories can contain release signing and production bindings.
    files = ("App.tsx", "index.ts", "package.json", "package-lock.json", "app.json",
             "app.config.js", "babel.config.js", "metro.config.js", "tsconfig.json", "eas.json")
    directories = ["src", "assets", "plugins"]
    if (source / "patches").is_dir():
        directories.append("patches")
    env = json.loads((source / "eas.json").read_text())["build"]["recette"]["env"]
    if env.get("EXPO_PUBLIC_MBC_SITES_AUTH") != "recette" or env.get("EXPO_PUBLIC_MBC_SITES_ORIGIN") != ORIGIN:
        raise ValueError("Le profil recette doit désigner le serveur de recette.")
    destination = destination.resolve()
    if destination.is_relative_to(WORKSPACE.resolve()):
        raise ValueError("Choisir un dossier de build en dehors des dépôts de développement.")
    destination.parent.mkdir(exist_ok=True, parents=True)
    if destination.exists():
        raise FileExistsError("Le dossier de sortie doit être nouveau.")
    with tempfile.TemporaryDirectory(dir=destination.parent) as scratch:
        stage = Path(scratch) / "project"
        stage.mkdir()
        for name in files:
            shutil.copyfile(source / name, stage / name)
        for name in directories:
            shutil.copytree(source / name, stage / name)
        # The projects use this install option. Personal registry credentials stay in the user's npm configuration.
        (stage / ".npmrc").write_text("legacy-peer-deps=true\n")
        (stage / ".env").write_text(f"EXPO_PUBLIC_MBC_SITES_AUTH=recette\nEXPO_PUBLIC_MBC_SITES_ORIGIN={ORIGIN}\n")
        stage.rename(destination)
    print(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=PROJECTS)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    prepare(args.platform, args.directory)
