# Build the Starlight site for one manifest.
#
# The manifest is a Nix file:
#   { title; description; site; base; project; revision; sources = [ { format; label; path; exclude ? []; } ]; }
# `path` values are Nix paths, so referencing them makes them build inputs.
{
  pkgs,
  lib ? pkgs.lib,
  manifest,
}:
let
  m = import manifest;
  # builtins.path copies each source into the store and returns the store path,
  # so the generator reads a path that exists inside the sandbox.
  sources = map (
    s:
    s
    // {
      path = toString (builtins.path {
        inherit (s) path;
        name = "preach-source";
      });
    }
  ) m.sources;
  compiled = {
    title = m.title or "Docs";
    description = m.description or "";
    site = m.site or "";
    base = m.base or "/";
    project = m.project or m.title or "";
    revision = m.revision or "";
    inherit sources;
  };
  manifestJson = pkgs.writeText "preach.manifest.json" (builtins.toJSON compiled);
  # Force every source into the sandbox closure.
  sourcePaths = map (s: toString s.path) m.sources;

  src = lib.cleanSourceWith {
    src = ../.;
    filter =
      path: _type:
      let
        name = baseNameOf path;
      in
      !(builtins.elem name [
        "node_modules"
        "dist"
        ".astro"
        "generated"
        ".git"
        ".bun"
        "result"
      ])
      && !(lib.hasSuffix "/src/content/docs" path);
  };
in
pkgs.buildNpmPackage {
  pname = "preach-site";
  version = "0.1.0";
  inherit src;

  npmDepsHash = "sha256-Aoyj+MGaGD+w9QxqyNoqlXwlf8mSe8Xpv3gc3tyhXcA=";

  preBuild = ''
    export PREACH_MANIFEST=${manifestJson}
    export PREACH_TITLE=${lib.escapeShellArg (m.title or "Docs")}
    export PREACH_DESCRIPTION=${lib.escapeShellArg (m.description or "")}
    export PREACH_SITE=${lib.escapeShellArg (m.site or "")}
    export PREACH_BASE=${lib.escapeShellArg (m.base or "/")}
    # Reference the paths so Nix keeps them as dependencies.
    export PREACH_INPUTS=${lib.escapeShellArg (lib.concatStringsSep " " sourcePaths)}
    node scripts/generate.mjs
  '';

  postBuild = "node scripts/finalize.mjs";

  installPhase = ''
    runHook preInstall
    cp -r dist $out
    runHook postInstall
  '';

  meta.description = m.title or "preach site";
}
