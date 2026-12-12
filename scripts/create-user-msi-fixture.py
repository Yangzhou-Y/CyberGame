"""Build a disposable, marker-only MSI for a standard-user Windows test VM.

Run on Windows with CPython 3.10–3.12 and pass a new output directory.
The VM itself does not need Python or a compiler.
"""

import gc
import hashlib
import json
import sys
from pathlib import Path
from uuid import uuid4

from msilib import CAB, Directory, Feature, add_tables, init_database, schema, sequence


def build(folder: Path) -> str:
    folder.mkdir()
    product = "{" + str(uuid4()).upper() + "}"
    name = "CyberGameMsiFixture-" + product[1:9]
    marker = folder / "marker.txt"
    marker.write_text("CyberGame disposable MSI marker", encoding="ascii")
    package = folder / "fixture.msi"
    db = init_database(str(package), schema, "CyberGame Disposable MSI Fixture",
                       product, "1.0.0", "CyberGame Test")
    summary = db.GetSummaryInformation(2)
    # Compressed package that requires no elevated rights. No ALLUSERS property.
    summary.SetProperty(15, 10)
    summary.SetProperty(14, 500)
    summary.Persist()
    add_tables(db, sequence)
    cabinet = CAB("payload")
    target = Directory(db, cabinet, None, str(folder), "TARGETDIR", "SourceDir")
    local = Directory(db, cabinet, target, ".", "LocalAppDataFolder", ".")
    location = Directory(db, cabinet, local, ".", "FixtureFolder", "CGFIX|" + name,
                         componentflags=0)
    feature = Feature(db, "Main", "Test fixture", "One text marker", 1)
    feature.set_current()
    location.start_component(keyfile=marker.name)
    location.add_file(marker.name)
    cabinet.commit(db)
    db.Commit()
    db.Close()
    return product


if __name__ == "__main__":
    output = Path(sys.argv[1]).resolve()
    code = build(output)
    # Release the remaining MSI summary and directory handles before hashing.
    gc.collect()
    digest = hashlib.sha256((output / "fixture.msi").read_bytes()).hexdigest()
    (output / "fixture.json").write_text(
        json.dumps({"product": code, "sha256": digest}), encoding="ascii"
    )
