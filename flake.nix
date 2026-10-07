{
  description = "preach — Astro Starlight documentation sites published into a SlopKit Push website";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" ];
      forAll =
        f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system} system);
    in
    {
      lib = forAll (pkgs: system: {
        # site { manifest } -> a store path holding the built static site.
        # `manifest` is a path to a Nix file describing the sources, with
        # paths relative to the manifest file.
        site =
          { manifest }:
          pkgs.callPackage ./nix/site.nix {
            inherit manifest;
          };
      });

      packages = forAll (pkgs: system: {
        site = self.lib.${system}.site { manifest = ./test/fixture/manifest.nix; };
      });
    };
}
