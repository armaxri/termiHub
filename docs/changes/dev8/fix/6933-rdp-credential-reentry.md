### Changed

- RDP: when the server rejects the sign-in, **Update credentials** now asks for
  the user name and domain as well as the password, prefilled with the current
  values. A corrected user name or domain is saved to the connection once the
  sign-in succeeds; the password is still only saved to the credential store
  when you tick Save (#6933).
- RDP connection editor: **Domain** now sits in the Authentication group right
  under Username (#6933).
