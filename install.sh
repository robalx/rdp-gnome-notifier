#!/bin/bash
set -Eeuo pipefail

UUID="rdp-overlay@czwarta.eu"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
GNOME_DATA_DIR="$HOME/.local/share/gnome-shell"
EXTENSIONS_DIR="$GNOME_DATA_DIR/extensions"
EXT_DIR="$EXTENSIONS_DIR/$UUID"
STAGING_ROOT="$GNOME_DATA_DIR/.rdp-overlay-staging"
BACKUP_ROOT="$GNOME_DATA_DIR/rdp-overlay-backups"
LOCK_FILE="$HOME/.${UUID}.install.lock"

STAGE_DIR=""
OLD_DIR=""
BACKUP_DIR=""
HAD_PREVIOUS=0
PREVIOUS_ENABLED=0
PREVIOUS_ACTIVE=0
BACKUP_READY=0
OLD_DISABLED=0
OLD_MOVED=0
NEW_INSTALLED=0
NEW_INACTIVE=0
SWAP_STARTED=0
INSTALL_SUCCESS=0

if ! command -v flock >/dev/null 2>&1; then
    echo "Required command not found: flock" >&2
    exit 1
fi

exec 9>>"$LOCK_FILE"
if ! flock -n 9; then
    echo "Another RDP Overlay installer is already running; aborting." >&2
    exit 1
fi

wait_until_inactive() {
    local active_extensions
    local attempt
    for ((attempt = 0; attempt < 50; attempt++)); do
        if ! active_extensions="$(gnome-extensions list --active)"; then
            echo "Could not read the extension activity state." >&2
            return 1
        fi
        if ! grep -Fxq "$UUID" <<< "$active_extensions"; then
            return 0
        fi
        sleep 0.1
    done
    echo "The extension is still active; files cannot be replaced safely." >&2
    return 1
}

wait_until_active() {
    local active_extensions
    local attempt
    for ((attempt = 0; attempt < 50; attempt++)); do
        if ! active_extensions="$(gnome-extensions list --active)"; then
            echo "Could not read the extension activity state." >&2
            return 1
        fi
        if grep -Fxq "$UUID" <<< "$active_extensions"; then
            return 0
        fi
        sleep 0.1
    done
    echo "GNOME Shell did not report the extension as active." >&2
    return 1
}

rollback_install() {
    NEW_INACTIVE=0
    local failed_dir
    local restored=0
    local rollback_complete=0

    trap - ERR
    trap '' INT TERM
    set +e

    if (( NEW_INSTALLED )); then
        if [[ ! -e "$EXT_DIR" ]]; then
            NEW_INSTALLED=0
        else
            if ! gnome-extensions disable "$UUID"; then
                echo "Warning: disabling the new version failed; checking its state." >&2
            fi
            if wait_until_inactive; then
                NEW_INACTIVE=1
            else
                echo "Warning: disabling the new version could not be confirmed." >&2
            fi
        fi

        if (( NEW_INACTIVE )) && [[ -e "$EXT_DIR" ]]; then
            if failed_dir="$(mktemp -d "$STAGING_ROOT/${UUID}.failed.XXXXXX")" &&
                mv -T -- "$EXT_DIR" "$failed_dir/extension"; then
                echo "Failed version preserved outside the destination directory: $failed_dir/extension" >&2
                NEW_INSTALLED=0
            else
                if [[ -n "${failed_dir:-}" && -d "$failed_dir" ]]; then
                    rmdir "$failed_dir"
                fi
                if rm -rf -- "$EXT_DIR"; then
                    echo "Removed the failed, inactive version from the destination directory." >&2
                    NEW_INSTALLED=0
                else
                    echo "Could not remove the inactive failed version from the destination directory." >&2
                fi
            fi
        elif (( NEW_INSTALLED && ! NEW_INACTIVE )); then
            echo "Could not move or remove the new version because its disable state could not be confirmed: $EXT_DIR" >&2
        fi
    fi

    if (( OLD_MOVED )); then
        if [[ ! -e "$EXT_DIR" ]] && mv -T -- "$OLD_DIR" "$EXT_DIR"; then
            OLD_MOVED=0
            restored=1
        else
            echo "The previous directory was not restored: the destination exists or the move failed." >&2
        fi
    elif (( HAD_PREVIOUS )) && [[ -d "$EXT_DIR" ]] && (( ! NEW_INSTALLED )); then
        restored=1
    fi

    if (( ! restored && HAD_PREVIOUS )) && [[ -d "$BACKUP_DIR/previous" ]] && [[ ! -e "$EXT_DIR" ]]; then
        if STAGE_DIR="$(mktemp -d "$STAGING_ROOT/${UUID}.restore.XXXXXX")"; then
            if cp -a "$BACKUP_DIR/previous/." "$STAGE_DIR/" &&
                mv -T -- "$STAGE_DIR" "$EXT_DIR"; then
                STAGE_DIR=""
                restored=1
                OLD_MOVED=0
            else
                echo "Could not restore the installation from the backup." >&2
            fi
        else
            echo "Could not restore the installation from the backup." >&2
        fi
    fi

    if (( restored )); then
        if (( PREVIOUS_ENABLED )); then
            if gnome-extensions enable "$UUID"; then
                if wait_until_active; then
                    echo "The previous version was restored and enabled." >&2
                    rollback_complete=1
                else
                    echo "The previous files were restored, but activation could not be confirmed." >&2
                fi
            else
                echo "The previous version was restored, but activation failed." >&2
            fi
        else
            if gnome-extensions disable "$UUID"; then
                if wait_until_inactive; then
                    echo "The previous version was restored in the disabled state." >&2
                    rollback_complete=1
                else
                    echo "The previous files were restored, but disabling could not be confirmed." >&2
                fi
            else
                echo "The previous files were restored, but the disabled state could not be confirmed." >&2
            fi
        fi
    elif (( ! HAD_PREVIOUS && ! NEW_INSTALLED )) && [[ ! -e "$EXT_DIR" ]]; then
        echo "The failed first installation was safely removed from the destination directory." >&2
        rollback_complete=1
    elif (( HAD_PREVIOUS )); then
        echo "Rollback failed. The previous copy remains at: $BACKUP_DIR/previous" >&2
    elif (( NEW_INSTALLED )); then
        echo "No previous installation exists; the failed version remains at $EXT_DIR because safe disable could not be confirmed." >&2
    else
        echo "There was no previous installation to restore." >&2
    fi

    if (( rollback_complete )); then
        SWAP_STARTED=0
        OLD_DISABLED=0
    fi

    set -e
}

handle_error() {
    local status="$1"
    trap - ERR
    echo "Installation aborted due to an error (exit code $status)." >&2

    if (( SWAP_STARTED || OLD_DISABLED )); then
        rollback_install
    fi

    exit "$status"
}

handle_signal() {
    local signal="$1"
    local status=130
    if [[ "$signal" == "TERM" ]]; then
        status=143
    fi

    trap '' INT TERM
    trap - ERR
    echo "Received signal $signal; aborting installation." >&2
    if (( SWAP_STARTED || OLD_DISABLED )); then
        rollback_install
    fi
    exit "$status"
}

cleanup() {
    local status="$?"
    local cleanup_failed=0
    trap - ERR EXIT
    set +e

    if [[ -n "$STAGE_DIR" && -d "$STAGE_DIR" ]] && ! rm -rf -- "$STAGE_DIR"; then
        echo "Could not remove the staging directory: $STAGE_DIR" >&2
        cleanup_failed=1
    fi
    if [[ -n "$OLD_DIR" && -d "$OLD_DIR" ]] && (( INSTALL_SUCCESS || ! OLD_MOVED )); then
        if ! rm -rf -- "$OLD_DIR"; then
            echo "Could not remove the previous version's temporary directory: $OLD_DIR" >&2
            cleanup_failed=1
        fi
    fi
    if (( ! BACKUP_READY )) && [[ -n "$BACKUP_DIR" && -d "$BACKUP_DIR" ]]; then
        if ! rm -rf -- "$BACKUP_DIR"; then
            echo "Could not remove the incomplete backup: $BACKUP_DIR" >&2
            cleanup_failed=1
        fi
    fi

    if (( status == 0 && cleanup_failed )); then
        status=1
    fi
    exit "$status"
}

trap 'handle_error "$?"' ERR
trap cleanup EXIT
trap 'handle_signal INT' INT
trap 'handle_signal TERM' TERM

echo "=== RDP Overlay Installer ==="
echo "UUID: $UUID"
echo "Destination: $EXT_DIR"
echo ""

for command in gnome-extensions glib-compile-schemas stat; do
    command -v "$command" >/dev/null || {
        echo "Required command not found: $command" >&2
        exit 1
    }
done

for source in extension.js metadata.json prefs.js schemas; do
    [[ -e "$SCRIPT_DIR/$source" ]] || {
        echo "Required file or directory not found: $SCRIPT_DIR/$source" >&2
        exit 1
    }
done

mkdir -p "$STAGING_ROOT" "$EXTENSIONS_DIR"
STAGE_DIR="$(mktemp -d "$STAGING_ROOT/${UUID}.XXXXXX")"

echo "Preparing the new version outside the extensions directory..."
cp "$SCRIPT_DIR/extension.js" "$SCRIPT_DIR/metadata.json" "$SCRIPT_DIR/prefs.js" "$STAGE_DIR/"
cp -R "$SCRIPT_DIR/schemas" "$STAGE_DIR/"
glib-compile-schemas --strict "$STAGE_DIR/schemas"
echo "Files copied and GSettings schema compiled."

STAGING_DEVICE="$(stat -c %d "$STAGE_DIR")"
EXTENSIONS_DEVICE="$(stat -c %d "$EXTENSIONS_DIR")"
if [[ "$STAGING_DEVICE" != "$EXTENSIONS_DEVICE" ]]; then
    echo "The staging and extensions directories are on different filesystems; aborting before replacement." >&2
    exit 1
fi

if [[ -L "$EXT_DIR" ]]; then
    echo "The destination directory is a symbolic link; refusing the update." >&2
    exit 1
fi
if [[ -e "$EXT_DIR" && ! -d "$EXT_DIR" ]]; then
    echo "The destination exists but is not a directory." >&2
    exit 1
fi
if [[ -d "$EXT_DIR" ]] && [[ "$(stat -c %d "$EXT_DIR")" != "$EXTENSIONS_DEVICE" ]]; then
    echo "The previous installation is on a different filesystem; aborting before replacement." >&2
    exit 1
fi

if [[ -d "$EXT_DIR" ]]; then
    HAD_PREVIOUS=1
    ENABLED_EXTENSIONS="$(gnome-extensions list --enabled)"
    ACTIVE_EXTENSIONS="$(gnome-extensions list --active)"

    if grep -Fxq "$UUID" <<< "$ENABLED_EXTENSIONS"; then
        PREVIOUS_ENABLED=1
    fi
    if grep -Fxq "$UUID" <<< "$ACTIVE_EXTENSIONS"; then
        PREVIOUS_ACTIVE=1
        PREVIOUS_ENABLED=1
    fi

    mkdir -p "$BACKUP_ROOT"
    BACKUP_DIR="$(mktemp -d "$BACKUP_ROOT/${UUID}-$(date +%Y%m%d-%H%M%S)-XXXXXX")"
    cp -a "$EXT_DIR" "$BACKUP_DIR/previous"
    BACKUP_READY=1
    echo "Previous installation backed up at: $BACKUP_DIR/previous"

    if (( PREVIOUS_ACTIVE )); then
        echo "Disabling the active version before replacement..."
        OLD_DISABLED=1
        gnome-extensions disable "$UUID"
        wait_until_inactive
    fi

    OLD_DIR="$(mktemp -d "$STAGING_ROOT/${UUID}.old.XXXXXX")"
    rmdir "$OLD_DIR"
fi

SWAP_STARTED=1
if (( HAD_PREVIOUS )); then
    mv -T -- "$EXT_DIR" "$OLD_DIR"
    OLD_MOVED=1
fi
NEW_INSTALLED=1
mv -T -- "$STAGE_DIR" "$EXT_DIR"
STAGE_DIR=""

echo "Enabling the new version..."
if gnome-extensions enable "$UUID" && wait_until_active; then
    echo "GNOME Shell confirmed that the extension is active."
else
    status=$?
    echo "Activation failed; restoring the previous version." >&2
    rollback_install
    exit "$status"
fi

INSTALL_SUCCESS=1
SWAP_STARTED=0
OLD_DISABLED=0
NEW_INSTALLED=0

echo ""
echo "Installation complete; the extension is active."
if (( HAD_PREVIOUS )); then
    echo "The previous version remains backed up at: $BACKUP_DIR/previous"
    echo "If the extension code changed, log out and back in so GNOME Shell reloads it."
else
    echo "This is a new installation; re-login is not required if GNOME Shell confirmed activation."
fi
echo "Changing GSettings values does not require a restart."
