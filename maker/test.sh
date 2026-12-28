#!/bin/sh
# The unit, property and model-checking tests. tool/build.py --for test cannot yet run a package with
# test_deps (it throws package.lock away), so the sources are staged here into one workspace.
cd "$(dirname "$0")" || exit 1
stage=$PWD/.stage
mkdir -p "$stage/maker" "$stage/num" "$stage/clmm/core" "$stage/bins/core" || exit 1
rm -f "$stage"/*/*.blood "$stage"/*/core/*.blood
cp ./*.blood tests/*.blood "$stage/maker/"
cp ../num/*.blood "$stage/num/"
cp ../clmm/core/*.blood "$stage/clmm/core/"
cp ../bins/core/*.blood "$stage/bins/core/"
# the verifier is a dependency of the tests only; tool/build.py cannot build a manifest that names it
sed -i '' 's/^}$/    test_deps: [ Dep { name: "verify", source: .Blood } ]\
}/' "$stage/maker/package.blood"
echo 'Workspace { toolchain: "0.0.25", members: ["maker", "num", "clmm/core", "bins/core"] }' > "$stage/workspace.blood"
cd "$stage/maker" && blood pkg lock >/dev/null && blood test "$@"
