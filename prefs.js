import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const DEFAULT_BORDER_COLOR = 'rgba(255, 0, 0, 0.65)';

function parseColor(value) {
    const color = new Gdk.RGBA();
    if (color.parse(value))
        return color;

    color.parse(DEFAULT_BORDER_COLOR);
    return color;
}

export default class RdpOverlayPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: 'Wygląd ramki',
        });

        const widthRow = new Adw.ActionRow({
            title: 'Grubość ramki',
            subtitle: 'Wybierz wartość od 1 do 10 pikseli.',
        });
        const widthSpin = new Gtk.SpinButton({
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 10,
                step_increment: 1,
                page_increment: 1,
            }),
            digits: 0,
            numeric: true,
            valign: Gtk.Align.CENTER,
        });
        widthSpin.set_value(settings.get_int('border-width'));
        widthSpin.connect('value-changed', () => {
            settings.set_int('border-width', widthSpin.get_value_as_int());
        });
        widthRow.add_suffix(widthSpin);
        widthRow.activatable_widget = widthSpin;

        const colorRow = new Adw.ActionRow({
            title: 'Kolor ramki',
        });
        const colorButton = new Gtk.ColorDialogButton({
            dialog: new Gtk.ColorDialog({with_alpha: true}),
            valign: Gtk.Align.CENTER,
        });
        colorButton.set_rgba(parseColor(settings.get_string('border-color')));
        colorButton.connect('notify::rgba', () => {
            settings.set_string('border-color', colorButton.get_rgba().to_string());
        });
        colorRow.add_suffix(colorButton);
        colorRow.activatable_widget = colorButton;

        const widthChangedId = settings.connect('changed::border-width', () => {
            widthSpin.set_value(settings.get_int('border-width'));
        });
        const colorChangedId = settings.connect('changed::border-color', () => {
            colorButton.set_rgba(parseColor(settings.get_string('border-color')));
        });
        window.connect('close-request', () => {
            settings.disconnect(widthChangedId);
            settings.disconnect(colorChangedId);
            return false;
        });

        group.add(widthRow);
        group.add(colorRow);
        page.add(group);
        window.add(page);
    }
}
