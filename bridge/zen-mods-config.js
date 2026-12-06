// zen-mods loader. AutoConfig ignores this first line, so it must stay a comment.
try {
  const directories = Cc["@mozilla.org/file/directory_service;1"].getService(Ci.nsIProperties);
  const root = directories.get("GreD", Ci.nsIFile);
  root.append("zenmods");
  if (root.exists()) {
    const io = Cc["@mozilla.org/network/io-service;1"].getService(Ci.nsIIOService);
    io.getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler)
      .setSubstitution("zenmods", io.newFileURI(root));
    ChromeUtils.importESModule("resource://zenmods/Boot.sys.mjs").boot();
  }
} catch (error) {
  Cu.reportError(error);
}
