{
  title = "preach fixture";
  description = "Fixture for the preach hermetic build.";
  site = "https://example.test";
  base = "/docs";
  project = "fixture";
  revision = "test";
  sources = [
    {
      format = "markdown";
      label = "Guides";
      path = ./docs;
    }
    {
      format = "nix";
      label = "Reference";
      path = ./nix;
    }
    {
      format = "cli";
      label = "CLI";
      path = ./cli.json;
    }
  ];
}
