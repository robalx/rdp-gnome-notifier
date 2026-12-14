import Meta from 'gi://Meta';
import St from 'gi://St';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk?version=4.0';
import GObject from 'gi://GObject';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DEFAULT_BORDER_COLOR = 'rgba(255, 0, 0, 0.65)';

export default class RdpOverlayExtension extends Extension {
    constructor(metadata) {
        super(metadata);
        this._overlay = null;
        this._settings = null;
        this._settingsChangedIds = [];
        this._controller = null;
        this._newHandleId = 0;
        this._screenCastHandles = new Set();
        this._remoteDesktopHandles = new Set();
        this._handleRegistrations = new Map();
        this._retryId = 0;
        this._rdpRetryId = 0;
        this._rdpConnectionPollId = 0;
        this._rdpServerProxy = null;
        this._rdpProxyPropertiesId = 0;
        this._rdpProxySignalId = 0;
        this._rdpEnabled = false;
        this._rdpPort = 3389;
        this._rdpClientConnected = false;
    }

    enable() {
        log('RdpOverlay: enable() start');
        this._settings = this.getSettings();
        this._settingsChangedIds = [
            this._settings.connect('changed::border-width', () => this._updateOverlayStyle()),
            this._settings.connect('changed::border-color', () => this._updateOverlayStyle()),
        ];
        this._setupController();
        this._setupRdpServerMonitor();
        this._startRdpConnectionPolling();
    }

    _setupController() {
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }

        const backend = global.backend;
        this._controller = backend?.get_remote_access_controller();

        if (!this._controller) {
            log('RdpOverlay: Controller niedostępny, ponawiam za 2s...');
            this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                this._retryId = 0;
                this._setupController();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        log('RdpOverlay: Wayland=' + Meta.is_wayland_compositor());

        this._newHandleId = this._controller.connect('new-handle', (ctrl, handle) => {
            this._onNewHandle(handle);
        });
        log('RdpOverlay: Podłączono new-handle, id=' + this._newHandleId);
    }

    _setupRdpServerMonitor() {
            if (this._rdpRetryId) {
                GLib.source_remove(this._rdpRetryId);
                this._rdpRetryId = 0;
            }

            try {
                this._rdpServerProxy = Gio.DBusProxy.new_for_bus_sync(
                    Gio.BusType.SESSION,
                    Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES,
                    null,
                    'org.gnome.RemoteDesktop.User',
                    '/org/gnome/RemoteDesktop/Rdp/Server',
                    'org.gnome.RemoteDesktop.Rdp.Server',
                    null
                );

                this._rdpProxyPropertiesId = this._rdpServerProxy.connect(
                    'g-properties-changed',
                    () => this._refreshRdpServerConfig()
                );
                this._rdpProxySignalId = this._rdpServerProxy.connect(
                    'g-signal',
                    (proxy, senderName, signalName) => {
                        if (signalName === 'Binding')
                            this._refreshRdpServerConfig();
                    }
                );
                this._refreshRdpServerConfig();
                log('RdpOverlay: Monitor serwera RDP podłączony');
            } catch (error) {
                this._rdpServerProxy = null;
                this._rdpEnabled = false;
                this._rdpClientConnected = false;
                log('RdpOverlay: Serwer RDP niedostępny, ponawiam za 2s: ' + error);
                this._rdpRetryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                    this._rdpRetryId = 0;
                    this._setupRdpServerMonitor();
                    return GLib.SOURCE_REMOVE;
                });
            }
    }

    _refreshRdpServerConfig() {
            if (!this._rdpServerProxy) {
                this._rdpEnabled = false;
                this._rdpClientConnected = false;
                this._syncOverlay();
                return;
            }

            this._rdpEnabled = this._getProxyBoolean('Enabled');
            this._rdpPort = this._getProxyInteger('Port', 3389);
            log('RdpOverlay: RDP enabled=' + this._rdpEnabled + ' port=' + this._rdpPort);
            this._pollRdpConnection();
    }

    _getProxyBoolean(propertyName) {
            const value = this._rdpServerProxy.get_cached_property(propertyName);
            if (!value)
                return false;
            return value.deepUnpack();
    }

    _getProxyInteger(propertyName, fallback) {
            const value = this._rdpServerProxy.get_cached_property(propertyName);
            if (!value)
                return fallback;
            const port = value.deepUnpack();
            return Number.isInteger(port) && port > 0 ? port : fallback;
    }

    _startRdpConnectionPolling() {
            if (this._rdpConnectionPollId)
                return;

            this._rdpConnectionPollId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                500,
                () => {
                    this._pollRdpConnection();
                    return GLib.SOURCE_CONTINUE;
                }
            );
    }

    _pollRdpConnection() {
            const connected = this._rdpEnabled && this._hasEstablishedRdpConnection();
            if (connected !== this._rdpClientConnected) {
                this._rdpClientConnected = connected;
                log('RdpOverlay: RDP client connected=' + connected);
            }
            this._syncOverlay();
    }

    _hasEstablishedRdpConnection() {
            for (const path of ['/proc/net/tcp', '/proc/net/tcp6']) {
                const result = GLib.file_get_contents(path);
                if (!result[0])
                    continue;

                let text;
                if (typeof result[1] === 'string') {
                    text = result[1];
                } else {
                    text = new TextDecoder('utf-8').decode(result[1]);
                }

                for (const line of text.split('\n').slice(1)) {
                    const fields = line.trim().split(/\s+/);
                    if (fields.length < 4)
                        continue;

                    const localAddress = fields[1];
                    const state = fields[3];
                    const separator = localAddress.lastIndexOf(':');
                    if (separator < 0)
                        continue;

                    const localPort = parseInt(localAddress.slice(separator + 1), 16);
                    if (state === '01' && localPort === this._rdpPort)
                        return true;
                }
            }
            return false;
    }

    _getHandleType(handle) {
        if (GObject.type_name_from_instance)
            return GObject.type_name_from_instance(handle);
        return handle.constructor.name;
    }

    _onNewHandle(handle) {
        if (this._handleRegistrations.has(handle)) {
            log('RdpOverlay: Ignoruję powtórną rejestrację uchwytu');
            return;
        }

        const typeName = this._getHandleType(handle);
        log('RdpOverlay: new-handle type=' + typeName + ' is_recording=' + handle.is_recording);

        if (typeName === 'MetaScreenCastSessionHandle') {
            // Nagrywanie ekranu nie jest sesją RDP.
        } else if (typeName === 'MetaRemoteDesktopSessionHandle') {
        } else {
            log('RdpOverlay: Nieznany typ, ignoruję');
            return;
        }

        const stoppedId = handle.connect('stopped', (h) => {
            this._onHandleStopped(h);
        });
        const recordingChangedId = handle.connect('notify::is-recording', (h) => {
            this._onRecordingChanged(h);
        });

        this._handleRegistrations.set(handle, {
            typeName,
            stoppedId,
            recordingChangedId,
        });

        this._onRecordingChanged(handle);
        this._syncOverlay();
    }

    _onHandleStopped(handle) {
        const typeName = this._getHandleType(handle);
        const registration = this._handleRegistrations.get(handle);

        if (registration) {
            if (registration.stoppedId)
                handle.disconnect(registration.stoppedId);
            if (registration.recordingChangedId)
                handle.disconnect(registration.recordingChangedId);
            this._handleRegistrations.delete(handle);
        }

        if (typeName === 'MetaScreenCastSessionHandle') {
            this._screenCastHandles.delete(handle);
        } else if (typeName === 'MetaRemoteDesktopSessionHandle') {
            this._remoteDesktopHandles.delete(handle);
        }

        this._syncOverlay();
    }

    _onRecordingChanged(handle) {
        const registration = this._handleRegistrations.get(handle);
        if (!registration)
            return;

        if (registration.typeName === 'MetaScreenCastSessionHandle') {
            if (handle.is_recording)
                this._screenCastHandles.delete(handle);
            else
                this._screenCastHandles.add(handle);
        } else if (registration.typeName === 'MetaRemoteDesktopSessionHandle') {
            this._remoteDesktopHandles.add(handle);
        }

        this._syncOverlay();
    }

    _syncOverlay() {
        log('RdpOverlay: sync screencast=' + this._screenCastHandles.size +
            ' remotedesktop=' + this._remoteDesktopHandles.size +
            ' rdpClient=' + this._rdpClientConnected);

        const hasRemoteDesktopHandles =
            this._screenCastHandles.size > 0 &&
            this._remoteDesktopHandles.size > 0;
        const shouldShow = this._rdpEnabled &&
            this._rdpClientConnected &&
            hasRemoteDesktopHandles;

        if (shouldShow)
            this._showOverlay();
        else
            this._hideOverlay();
    }

    _getOverlayStyle() {
        const width = Math.max(1, Math.min(10, this._settings.get_int('border-width')));
        const color = new Gdk.RGBA();
        const configuredColor = this._settings.get_string('border-color');

        if (!color.parse(configuredColor))
            color.parse(DEFAULT_BORDER_COLOR);

        return `border: ${width}px solid ${color.to_string()}; background-color: transparent;`;
    }

    _updateOverlayStyle() {
        if (this._overlay)
            this._overlay.set_style(this._getOverlayStyle());
    }

    _showOverlay() {
        if (this._overlay)
            return;

        const monitor = Main.layoutManager.primaryMonitor;
        log('RdpOverlay: Tworzę overlay');

        this._overlay = new St.Bin({
            style: this._getOverlayStyle(),
            reactive: false,
            can_focus: false,
            track_hover: false,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });

        Main.uiGroup.add_child(this._overlay);
    }

    _hideOverlay() {
        if (this._overlay) {
            Main.uiGroup.remove_child(this._overlay);
            this._overlay.destroy();
            this._overlay = null;
        }
    }

    disable() {
        log('RdpOverlay: disable()');
        if (this._settings) {
            for (const id of this._settingsChangedIds)
                this._settings.disconnect(id);
        }
        this._settingsChangedIds = [];
        this._settings = null;

        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }
        if (this._rdpRetryId) {
            GLib.source_remove(this._rdpRetryId);
            this._rdpRetryId = 0;
        }
        if (this._rdpConnectionPollId) {
            GLib.source_remove(this._rdpConnectionPollId);
            this._rdpConnectionPollId = 0;
        }
        if (this._controller && this._newHandleId) {
            this._controller.disconnect(this._newHandleId);
            this._newHandleId = 0;
        }
        this._controller = null;

        if (this._rdpServerProxy) {
            if (this._rdpProxyPropertiesId)
                this._rdpServerProxy.disconnect(this._rdpProxyPropertiesId);
            if (this._rdpProxySignalId)
                this._rdpServerProxy.disconnect(this._rdpProxySignalId);
        }
        this._rdpProxyPropertiesId = 0;
        this._rdpProxySignalId = 0;
        this._rdpServerProxy = null;

        for (const [handle, registration] of this._handleRegistrations) {
            if (registration.stoppedId)
                handle.disconnect(registration.stoppedId);
            if (registration.recordingChangedId)
                handle.disconnect(registration.recordingChangedId);
        }
        this._handleRegistrations.clear();
        this._screenCastHandles.clear();
        this._remoteDesktopHandles.clear();
        this._rdpEnabled = false;
        this._rdpClientConnected = false;

        this._hideOverlay();
    }
}
