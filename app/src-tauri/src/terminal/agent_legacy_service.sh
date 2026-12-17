# shellcheck shell=sh
# Included by agent_setup_posix.rs into the setup script, and run on its own
# by every deploy or update. The caller defines say() and $LEGACY_SUDO. It has
# no single quote anywhere, comments included: a deploy runs it inside the single quotes of sh -c.
#
# The root systemd unit that the "Install as service" option of the setup wrote
# before #7662. It ran the agent as root from a path the login user can write,
# and the desktop never used it. Only that unit is removed: the termiHub
# description and no User= line. A unit written for a user, such as the one
# crates/agent/install.sh installs, is left alone. $LEGACY_SUDO is the prefix
# for the changes; the unit itself is world-readable.
LEGACY_UNIT_DIR=/etc/systemd/system
LEGACY_UNIT="$LEGACY_UNIT_DIR/termihub-agent.service"
# Whether that root unit is there. Reads only, so it needs no sudo (#7858).
legacy_service_present() {
    [ -f "$LEGACY_UNIT" ] &&
        grep -qx "Description=termiHub Agent" "$LEGACY_UNIT" 2>/dev/null &&
        ! grep -q "^ *User=" "$LEGACY_UNIT" 2>/dev/null
}
remove_legacy_service() {
    legacy_service_present || return 0
    say "[..] Removing the termihub-agent service an earlier setup installed (it ran as root)"
    $LEGACY_SUDO systemctl stop termihub-agent >/dev/null 2>&1 || true
    $LEGACY_SUDO systemctl disable --quiet termihub-agent >/dev/null 2>&1 || true
    $LEGACY_SUDO rm -f "$LEGACY_UNIT" >/dev/null 2>&1 || true
    if [ -e "$LEGACY_UNIT" ]; then
        say "[warn] The service could not be removed. Remove it as root:"
        say "       systemctl disable --now termihub-agent; rm $LEGACY_UNIT; systemctl daemon-reload"
        return 1
    fi
    $LEGACY_SUDO systemctl daemon-reload >/dev/null 2>&1 || true
    say "[ok] Service removed"
}
