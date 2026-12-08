### Fixed

- Remote desktop (RDP, VNC): sessions are sharp on HiDPI and Retina screens.
  The view now draws in device pixels, so **1:1 Pixel** shows one remote pixel
  per screen pixel, **Match window** asks the remote for the full screen
  resolution of the tab, and **Fit to tab** smooths a downscaled desktop
  instead of dropping rows. RDP sessions also tell the server the display
  scale (for example 200 %), so Windows scales its UI rather than showing tiny
  text. Moving the window to a display with another scale updates the view
  (#6928).
