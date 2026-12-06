# Fluid Motion

Animations for Zen Browser: new tabs slide in, groups pop, sidebar labels settle after expanding,
buttons press, menus and address bar results ease in, and the page rises in when you switch tabs.

Only `transform`, `opacity`, `clip-path` and colours are animated, so nothing causes layout while
it runs. The mod follows the system "reduce motion" setting.

`chrome.css` works on its own as a Zen mod. Two effects need the zen-mods loader from the same
repository, because CSS cannot do them: tabs gliding into place when another tab opens or closes,
and the page sliding when the sidebar expands or collapses.

## Settings

- **Turn off the fade when switching tabs** (`mod.fluidmotion.no-page-fade`)
- **Turn off menu and panel animations** (`mod.fluidmotion.no-popups`)
