/**
 * browser-hardware.js
 * In-browser hardware integration for Cloud / SaaS POS
 * Covers: Thermal Bill Printing (WebUSB & Browser Dialog), Paper Size, Auto-Print,
 * Barcode Scanner live verification, and Weighing Scale (Web Serial).
 * (Note: Cash Drawer explicitly excluded as per specification).
 */
(function (window, $) {
    'use strict';

    window.PosnicPro = window.PosnicPro || {};

    var STORAGE_KEY = 'browser_hardware_settings';
    var defaultSettings = {
        print_mode: 'dialog', // 'dialog' | 'webusb' | 'network'
        paper_size: '80mm',   // '80mm' | '58mm' | 'a4'
        auto_print: true,
        copies: 1,
        network_ip: '192.168.1.100',
        network_port: 9100,
        usb_device_name: '',
        scale_enabled: false,
        scale_baud: 9600
    };

    function getSettings() {
        try {
            var raw = PosnicPro.local ? PosnicPro.local.get(STORAGE_KEY) : localStorage.getItem(STORAGE_KEY);
            if (raw) {
                return Object.assign({}, defaultSettings, typeof raw === 'string' ? JSON.parse(raw) : raw);
            }
        } catch (e) {
            console.warn('[browserHardware] could not read settings:', e);
        }
        return Object.assign({}, defaultSettings);
    }

    function saveSettings(cfg) {
        var current = getSettings();
        var updated = Object.assign({}, current, cfg);
        try {
            var str = JSON.stringify(updated);
            if (PosnicPro.local) PosnicPro.local.set(STORAGE_KEY, str);
            else localStorage.setItem(STORAGE_KEY, str);
        } catch (e) {
            console.warn('[browserHardware] could not save settings:', e);
        }
        return updated;
    }

    // Audio synthesizer for barcode scanner confirmation beep
    function playScannerBeep() {
        try {
            var AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            var ctx = new AudioCtx();
            var osc = ctx.createOscillator();
            var gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.type = 'sine';
            osc.frequency.setValueAtTime(1750, ctx.currentTime);
            gain.gain.setValueAtTime(0.25, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.12);
        } catch (e) {}
    }

    // Basic ESC/POS byte builder for WebUSB Thermal Receipt Printing
    var ESCPOS = {
        INIT: new Uint8Array([0x1B, 0x40]),
        ALIGN_LEFT: new Uint8Array([0x1B, 0x61, 0x00]),
        ALIGN_CENTER: new Uint8Array([0x1B, 0x61, 0x01]),
        ALIGN_RIGHT: new Uint8Array([0x1B, 0x61, 0x02]),
        BOLD_ON: new Uint8Array([0x1B, 0x45, 0x01]),
        BOLD_OFF: new Uint8Array([0x1B, 0x45, 0x00]),
        DOUBLE_SIZE_ON: new Uint8Array([0x1D, 0x21, 0x11]),
        DOUBLE_SIZE_OFF: new Uint8Array([0x1D, 0x21, 0x00]),
        FEED_CUT: new Uint8Array([0x0A, 0x0A, 0x0A, 0x1D, 0x56, 0x42, 0x03]),
        encodeText: function (str) {
            var encoder = new TextEncoder();
            return encoder.encode(str + '\n');
        },
        concatBuffers: function (buffers) {
            var total = buffers.reduce(function (sum, b) { return sum + b.length; }, 0);
            var res = new Uint8Array(total);
            var offset = 0;
            buffers.forEach(function (b) {
                res.set(b, offset);
                offset += b.length;
            });
            return res;
        }
    };

    // Paired WebUSB device in memory
    var activeUsbDevice = null;

    async function pairUsbPrinter() {
        if (!navigator.usb) {
            alert('WebUSB is not supported in this browser. Please use Google Chrome or Microsoft Edge.');
            return null;
        }
        try {
            var device = await navigator.usb.requestDevice({ filters: [] });
            if (device) {
                activeUsbDevice = device;
                var devName = device.productName || (device.manufacturerName ? device.manufacturerName + ' Printer' : 'USB Thermal Printer');
                saveSettings({ usb_device_name: devName });
                $('#browser_usb_device_status').html('<span class="text-success font-weight-bold"><i class="feather icon-check-circle mr-1"></i>Connected: ' + PosnicPro.escapeHtml(devName) + '</span>');
                $('#btn_test_webusb_print').prop('disabled', false);
                PosnicPro.alert('success', 'USB Printer paired: ' + devName);
                return device;
            }
        } catch (err) {
            if (err.name !== 'NotFoundError') {
                PosnicPro.alert('error', 'USB Pairing error: ' + (err.message || err));
            }
        }
        return null;
    }

    async function sendRawUsb(dataBytes) {
        if (!navigator.usb) throw new Error('WebUSB not supported');
        var devices = await navigator.usb.getDevices();
        var device = activeUsbDevice || devices[0];
        if (!device) {
            throw new Error('No USB printer paired. Click "Pair USB Printer" first.');
        }
        if (!device.opened) {
            await device.open();
        }
        if (device.configuration === null) {
            await device.selectConfiguration(1);
        }

        // Find printer interface or claim 0
        var ifaceNumber = 0;
        var outEndpoint = 1;
        var interfaces = (device.configuration && device.configuration.interfaces) || [];
        for (var i = 0; i < interfaces.length; i++) {
            var iface = interfaces[i];
            var alt = iface.alternates && iface.alternates[0];
            if (alt) {
                if (alt.interfaceClass === 7) { // Class 7 = Printer
                    ifaceNumber = iface.interfaceNumber;
                }
                var ep = (alt.endpoints || []).find(function (e) { return e.direction === 'out'; });
                if (ep) {
                    outEndpoint = ep.endpointNumber;
                }
            }
        }

        try {
            await device.claimInterface(ifaceNumber);
        } catch (e) {
            // Already claimed is okay
        }

        await device.transferOut(outEndpoint, dataBytes);
        return true;
    }

    function buildSampleEscPos() {
        var storeName = PosnicPro.local ? PosnicPro.local.get('storename') || 'Socially POS' : 'Socially POS';
        var branchName = PosnicPro.local ? PosnicPro.local.get('branchname') || 'Main Counter' : 'Main Counter';
        var now = new Date().toLocaleString();

        var parts = [
            ESCPOS.INIT,
            ESCPOS.ALIGN_CENTER,
            ESCPOS.BOLD_ON,
            ESCPOS.DOUBLE_SIZE_ON,
            ESCPOS.encodeText(storeName),
            ESCPOS.DOUBLE_SIZE_OFF,
            ESCPOS.BOLD_OFF,
            ESCPOS.encodeText(branchName),
            ESCPOS.encodeText('TEST THERMAL RECEIPT'),
            ESCPOS.encodeText(now),
            ESCPOS.ALIGN_LEFT,
            ESCPOS.encodeText('--------------------------------'),
            ESCPOS.encodeText('Item 1                      Rs. 100.00'),
            ESCPOS.encodeText('Item 2                      Rs. 250.00'),
            ESCPOS.encodeText('--------------------------------'),
            ESCPOS.BOLD_ON,
            ESCPOS.encodeText('TOTAL AMOUNT:               Rs. 350.00'),
            ESCPOS.BOLD_OFF,
            ESCPOS.encodeText('Payment Mode:                     Cash'),
            ESCPOS.encodeText('--------------------------------'),
            ESCPOS.ALIGN_CENTER,
            ESCPOS.encodeText('Direct WebUSB Silent Print Ready!'),
            ESCPOS.encodeText('Thank you for your business!'),
            ESCPOS.FEED_CUT
        ];
        return ESCPOS.concatBuffers(parts);
    }

    function testBrowserDialogPrint() {
        var storeName = PosnicPro.local ? PosnicPro.local.get('storename') || 'Socially POS' : 'Socially POS';
        var branchName = PosnicPro.local ? PosnicPro.local.get('branchname') || 'Main Store' : 'Main Store';
        var date = new Date().toLocaleString();
        var settings = getSettings();
        var widthMm = settings.paper_size === '58mm' ? 58 : settings.paper_size === 'a4' ? 210 : 80;

        var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Test Receipt</title>' +
            '<style>' +
            '@page { size: ' + widthMm + 'mm auto; margin: 0; }' +
            'body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace; font-size: 13px; line-height: 1.35; margin: 0; padding: 12px; width: ' + widthMm + 'mm; box-sizing: border-box; color: #000; }' +
            '.center { text-align: center; }' +
            '.bold { font-weight: bold; }' +
            '.title { font-size: 18px; margin-bottom: 2px; }' +
            '.divider { border-bottom: 1px dashed #000; margin: 8px 0; }' +
            '.row { display: flex; justify-content: space-between; margin-bottom: 4px; }' +
            '.total { font-size: 15px; font-weight: bold; margin-top: 6px; }' +
            '</style></head><body>' +
            '<div class="center bold title">' + PosnicPro.escapeHtml(storeName) + '</div>' +
            '<div class="center">' + PosnicPro.escapeHtml(branchName) + '</div>' +
            '<div class="center" style="font-size: 11px;">' + PosnicPro.escapeHtml(date) + '</div>' +
            '<div class="center bold" style="margin-top: 4px;">TEST RECEIPT</div>' +
            '<div class="divider"></div>' +
            '<div class="row"><span>1x White Embroidered Dress</span><span>Rs. 4,500.00</span></div>' +
            '<div class="row"><span>1x Premium Silk Scarf</span><span>Rs. 1,200.00</span></div>' +
            '<div class="divider"></div>' +
            '<div class="row total"><span>GRAND TOTAL</span><span>Rs. 5,700.00</span></div>' +
            '<div class="row" style="font-size: 12px;"><span>Payment (Cash)</span><span>Rs. 5,700.00</span></div>' +
            '<div class="divider"></div>' +
            '<div class="center" style="margin-top: 8px;">Cloud POS Thermal Print Test Successful!</div>' +
            '<div class="center" style="font-size: 11px; margin-top: 4px;">Thank you for shopping with us!</div>' +
            '</body></html>';

        var frame = $('<iframe style="position:fixed;left:-9999px;top:0;width:400px;height:400px;border:none;"></iframe>');
        $('body').append(frame);
        var doc = frame[0].contentWindow.document;
        doc.open();
        doc.write(html);
        doc.close();

        setTimeout(function () {
            frame[0].contentWindow.focus();
            frame[0].contentWindow.print();
            setTimeout(function () { frame.remove(); }, 2000);
        }, 300);
    }

    // Render the Devices & Bill Printing Interface
    function render(container) {
        if (!container || !container.length) return;

        // Force header title and core hint to say Devices & Bill Printing
        $('#settings_page_title').text('Devices & Bill Printing');
        $('.settings-core-hint').text('Configure in-browser thermal receipt printing, paper size, auto-print, and connected barcode / weighing devices.');

        var settings = getSettings();
        var hasWebUsb = !!navigator.usb;
        var hasWebSerial = !!navigator.serial;

        var html = '<div class="browser-hardware-panel">' +
            '  <!-- Header Banner -->' +
            '  <div class="mb-4 pb-3 border-bottom">' +
            '    <h4 class="mb-1 font-weight-bold" style="color: #2b3b52;">' +
            '      <i class="feather icon-printer mr-2 text-primary"></i>Devices & Bill Printing' +
            '    </h4>' +
            '    <p class="text-muted mb-0" style="font-size: 0.92rem;">' +
            '      Manage thermal receipt printing, roll width, auto-print on sale, and connected barcode scanners directly in your browser.' +
            '    </p>' +
            '  </div>' +

            '  <div class="row">' +
            '    <!-- Column 1: Bill & Thermal Receipt Printing -->' +
            '    <div class="col-lg-7 col-xl-7 mb-4">' +
            '      <div class="card h-100 shadow-sm border-0" style="background: #ffffff; border-radius: 12px; border: 1px solid #e9ecef;">' +
            '        <div class="card-header bg-white py-3 border-bottom d-flex align-items-center justify-content-between">' +
            '          <h5 class="mb-0 font-weight-bold" style="color: #334155; font-size: 1.05rem;">' +
            '            <i class="feather icon-file-text mr-2 text-primary"></i>Receipt & Bill Printer' +
            '          </h5>' +
            '          <span class="badge badge-primary font-weight-normal px-2 py-1">Receipts</span>' +
            '        </div>' +
            '        <div class="card-body p-4">' +
            '          <!-- Print Mode -->' +
            '          <div class="form-group mb-3">' +
            '            <label for="hw_print_mode" class="font-weight-bold text-dark mb-1">Printing Method</label>' +
            '            <select id="hw_print_mode" class="form-control custom-select">' +
            '              <option value="dialog"' + (settings.print_mode === 'dialog' ? ' selected' : '') + '>Standard Browser Print Dialog (Window Print / Thermal Preview)</option>' +
            '              <option value="webusb"' + (settings.print_mode === 'webusb' ? ' selected' : '') + (!hasWebUsb ? ' disabled' : '') + '>Direct WebUSB ESC/POS (Fastest Instant Thermal Print)' + (!hasWebUsb ? ' - Chrome Only' : '') + '</option>' +
            '              <option value="network"' + (settings.print_mode === 'network' ? ' selected' : '') + '>Network / LAN Thermal Printer (Wi-Fi / Ethernet RAW Port 9100)</option>' +
            '            </select>' +
            '            <small class="form-text text-muted">Select how receipts should be printed when billing on this counter.</small>' +
            '          </div>' +

            '          <!-- Paper Size -->' +
            '          <div class="form-group mb-3">' +
            '            <label for="hw_paper_size" class="font-weight-bold text-dark mb-1">Receipt Paper Roll Size</label>' +
            '            <select id="hw_paper_size" class="form-control custom-select">' +
            '              <option value="80mm"' + (settings.paper_size === '80mm' ? ' selected' : '') + '>80 mm (Standard POS Thermal Receipt Roll - 3 Inch)</option>' +
            '              <option value="58mm"' + (settings.paper_size === '58mm' ? ' selected' : '') + '>58 mm (Compact Thermal Receipt Roll - 2 Inch)</option>' +
            '              <option value="a4"' + (settings.paper_size === 'a4' ? ' selected' : '') + '>A4 Full Page Sheet (Standard Invoice)</option>' +
            '            </select>' +
            '          </div>' +

            '          <!-- Auto Print on Sale Toggle -->' +
            '          <div class="custom-control custom-switch mb-3 p-2 bg-light rounded d-flex align-items-center" style="gap: 10px;">' +
            '            <input type="checkbox" class="custom-control-input" id="hw_auto_print"' + (settings.auto_print ? ' checked' : '') + '>' +
            '            <label class="custom-control-label font-weight-bold text-dark mb-0 ml-2" for="hw_auto_print" style="cursor: pointer;">' +
            '              Auto-Print receipt when sale is completed' +
            '            </label>' +
            '          </div>' +
            '          <p class="text-muted small pl-1 mb-3" style="margin-top: -8px;">When enabled, completing payment on the sale screen immediately triggers the receipt print.</p>' +

            '          <!-- Number of Copies -->' +
            '          <div class="form-group mb-4">' +
            '            <label for="hw_copies" class="font-weight-bold text-dark mb-1">Receipt Copies</label>' +
            '            <input type="number" min="1" max="5" id="hw_copies" class="form-control" style="max-width: 150px;" value="' + (settings.copies || 1) + '">' +
            '          </div>' +

            '          <!-- WebUSB Box -->' +
            '          <div id="hw_webusb_box" class="p-3 mb-3 rounded border" style="background: #f8fafc; ' + (settings.print_mode === 'webusb' ? '' : 'display:none;') + '">' +
            '            <h6 class="font-weight-bold mb-2"><i class="feather icon-cpu mr-1 text-primary"></i>WebUSB Thermal Printer Pairing</h6>' +
            '            <div id="browser_usb_device_status" class="mb-2 text-muted small">' +
            (settings.usb_device_name ? '<span class="text-success font-weight-bold"><i class="feather icon-check-circle mr-1"></i>Paired: ' + PosnicPro.escapeHtml(settings.usb_device_name) + '</span>' : '<span>No USB printer paired yet. Click button below to pair.</span>') +
            '            </div>' +
            '            <div class="d-flex flex-wrap" style="gap: 8px;">' +
            '              <button type="button" class="btn btn-outline-primary btn-sm" id="btn_pair_webusb">' +
            '                <i class="feather icon-link mr-1"></i>Pair USB Printer' +
            '              </button>' +
            '              <button type="button" class="btn btn-primary btn-sm" id="btn_test_webusb_print">' +
            '                <i class="feather icon-printer mr-1"></i>Test WebUSB Print' +
            '              </button>' +
            '            </div>' +
            '          </div>' +

            '          <!-- Network Printer Box -->' +
            '          <div id="hw_network_box" class="p-3 mb-3 rounded border" style="background: #f8fafc; ' + (settings.print_mode === 'network' ? '' : 'display:none;') + '">' +
            '            <h6 class="font-weight-bold mb-2"><i class="feather icon-wifi mr-1 text-primary"></i>Network / LAN Printer Connection</h6>' +
            '            <div class="form-row">' +
            '              <div class="form-group col-md-8 mb-2">' +
            '                <label class="small font-weight-bold">Printer IP Address</label>' +
            '                <input type="text" id="hw_network_ip" class="form-control form-control-sm" placeholder="192.168.1.100" value="' + PosnicPro.escapeHtml(settings.network_ip || '192.168.1.100') + '">' +
            '              </div>' +
            '              <div class="form-group col-md-4 mb-2">' +
            '                <label class="small font-weight-bold">Port</label>' +
            '                <input type="number" id="hw_network_port" class="form-control form-control-sm" value="' + (settings.network_port || 9100) + '">' +
            '              </div>' +
            '            </div>' +
            '          </div>' +

            '          <!-- Action Buttons -->' +
            '          <div class="d-flex flex-wrap align-items-center pt-2" style="gap: 10px;">' +
            '            <button type="button" class="btn btn-primary px-4" id="btn_save_hardware_settings">' +
            '              <i class="feather icon-save mr-1"></i>Save Settings' +
            '            </button>' +
            '            <button type="button" class="btn btn-outline-secondary" id="btn_test_dialog_print">' +
            '              <i class="feather icon-printer mr-1"></i>Test Print Receipt (Preview)' +
            '            </button>' +
            '          </div>' +
            '        </div>' +
            '      </div>' +
            '    </div>' +

            '    <!-- Column 2: Barcode Scanner & Weighing Scale -->' +
            '    <div class="col-lg-5 col-xl-5 mb-4">' +
            '      <!-- Barcode Scanner Card -->' +
            '      <div class="card shadow-sm border-0 mb-4" style="background: #ffffff; border-radius: 12px; border: 1px solid #e9ecef;">' +
            '        <div class="card-header bg-white py-3 border-bottom d-flex align-items-center justify-content-between">' +
            '          <h5 class="mb-0 font-weight-bold" style="color: #334155; font-size: 1.05rem;">' +
            '            <i class="feather icon-maximize mr-2 text-primary"></i>Barcode Scanner' +
            '          </h5>' +
            '          <span class="badge badge-success font-weight-normal px-2 py-1">Plug &amp; Play</span>' +
            '        </div>' +
            '        <div class="card-body p-4">' +
            '          <p class="text-muted small mb-3">' +
            '            USB and Bluetooth handheld barcode scanners work in standard <strong>HID Keyboard Mode</strong> in Google Chrome and Edge out of the box. No drivers or extra software required.' +
            '          </p>' +
            '          <div class="form-group mb-2">' +
            '            <label for="hw_barcode_test" class="font-weight-bold text-dark small mb-1">' +
            '              <i class="feather icon-zap mr-1 text-warning"></i>Live Barcode Scanner Test:' +
            '            </label>' +
            '            <input type="text" id="hw_barcode_test" class="form-control" placeholder="Click here and scan any barcode..." autocomplete="off">' +
            '          </div>' +
            '          <div id="hw_barcode_feedback" class="p-2 rounded border bg-light text-muted small text-center" style="min-height: 40px; display: flex; align-items: center; justify-content: center;">' +
            '            Ready. Scan a barcode above to test audio and reading.' +
            '          </div>' +
            '        </div>' +
            '      </div>' +

            '      <!-- Weighing Scale Card -->' +
            '      <div class="card shadow-sm border-0" style="background: #ffffff; border-radius: 12px; border: 1px solid #e9ecef;">' +
            '        <div class="card-header bg-white py-3 border-bottom d-flex align-items-center justify-content-between">' +
            '          <h5 class="mb-0 font-weight-bold" style="color: #334155; font-size: 1.05rem;">' +
            '            <i class="feather icon-activity mr-2 text-primary"></i>Weighing Scale' +
            '          </h5>' +
            '          <span class="badge badge-info font-weight-normal px-2 py-1">Web Serial</span>' +
            '        </div>' +
            '        <div class="card-body p-4">' +
            '          <p class="text-muted small mb-3">' +
            '            Connect digital weighing scales via USB or RS-232 Serial COM port to automatically read live weight into the sale screen.' +
            '          </p>' +
            '          <div class="custom-control custom-switch mb-3 p-2 bg-light rounded d-flex align-items-center">' +
            '            <input type="checkbox" class="custom-control-input" id="hw_scale_enabled"' + (settings.scale_enabled ? ' checked' : '') + '>' +
            '            <label class="custom-control-label font-weight-bold text-dark mb-0 ml-2" for="hw_scale_enabled" style="cursor: pointer;">' +
            '              Enable Weighing Machine Integration' +
            '            </label>' +
            '          </div>' +
            '          <div class="form-group mb-3">' +
            '            <label for="hw_scale_baud" class="small font-weight-bold text-dark mb-1">Scale Baud Rate</label>' +
            '            <select id="hw_scale_baud" class="form-control form-control-sm custom-select" style="max-width: 160px;">' +
            '              <option value="9600"' + (settings.scale_baud === 9600 ? ' selected' : '') + '>9600 (Standard)</option>' +
            '              <option value="4800"' + (settings.scale_baud === 4800 ? ' selected' : '') + '>4800</option>' +
            '              <option value="19200"' + (settings.scale_baud === 19200 ? ' selected' : '') + '>19200</option>' +
            '            </select>' +
            '          </div>' +
            '          <button type="button" class="btn btn-outline-info btn-sm" id="btn_connect_scale"' + (!hasWebSerial ? ' disabled' : '') + '>' +
            '            <i class="feather icon-link mr-1"></i>' + (hasWebSerial ? 'Connect / Test Scale' : 'Serial Port Not Supported in Browser') +
            '          </button>' +
            '          <div id="hw_scale_live_reading" class="mt-2 text-muted small" style="display:none;"></div>' +
            '        </div>' +
            '      </div>' +
            '    </div>' +
            '  </div>' +
            '</div>';

        container.html(html);

        // Bind events
        bindEvents(container);
    }

    function bindEvents(container) {
        // Toggle print mode boxes
        container.find('#hw_print_mode').on('change', function () {
            var mode = $(this).val();
            container.find('#hw_webusb_box').toggle(mode === 'webusb');
            container.find('#hw_network_box').toggle(mode === 'network');
        });

        // Save settings button
        container.find('#btn_save_hardware_settings').on('click', function () {
            var cfg = {
                print_mode: container.find('#hw_print_mode').val(),
                paper_size: container.find('#hw_paper_size').val(),
                auto_print: container.find('#hw_auto_print').is(':checked'),
                copies: parseInt(container.find('#hw_copies').val(), 10) || 1,
                network_ip: container.find('#hw_network_ip').val() || '192.168.1.100',
                network_port: parseInt(container.find('#hw_network_port').val(), 10) || 9100,
                scale_enabled: container.find('#hw_scale_enabled').is(':checked'),
                scale_baud: parseInt(container.find('#hw_scale_baud').val(), 10) || 9600
            };
            saveSettings(cfg);
            if (PosnicPro.alert) {
                PosnicPro.alert('success', 'Hardware & Bill Printing settings saved!');
            } else {
                alert('Hardware & Bill Printing settings saved!');
            }
        });

        // Test Print (Dialog)
        container.find('#btn_test_dialog_print').on('click', function () {
            testBrowserDialogPrint();
        });

        // Pair WebUSB
        container.find('#btn_pair_webusb').on('click', function () {
            pairUsbPrinter();
        });

        // Test WebUSB Print
        container.find('#btn_test_webusb_print').on('click', async function () {
            try {
                var bytes = buildSampleEscPos();
                await sendRawUsb(bytes);
                PosnicPro.alert('success', 'Test receipt sent to USB Thermal Printer!');
            } catch (err) {
                PosnicPro.alert('error', 'WebUSB Print Failed: ' + (err.message || err));
            }
        });

        // Barcode Scanner Live Test
        container.find('#hw_barcode_test').on('keydown', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                var val = $(this).val().trim();
                if (val) {
                    playScannerBeep();
                    var time = new Date().toLocaleTimeString();
                    container.find('#hw_barcode_feedback').html(
                        '<span class="text-success font-weight-bold"><i class="feather icon-check-circle mr-1"></i>Scanned Barcode: <span class="badge badge-success px-2 py-1 ml-1" style="font-size: 0.95rem;">' + PosnicPro.escapeHtml(val) + '</span> (' + val.length + ' chars) at ' + time + '</span>'
                    );
                    $(this).val('').focus();
                }
            }
        });

        // Connect Weighing Scale via Web Serial
        container.find('#btn_connect_scale').on('click', async function () {
            if (!navigator.serial) {
                alert('Web Serial API is not supported in this browser. Please use Google Chrome or Microsoft Edge.');
                return;
            }
            try {
                var port = await navigator.serial.requestPort();
                var baud = parseInt(container.find('#hw_scale_baud').val(), 10) || 9600;
                await port.open({ baudRate: baud });
                container.find('#hw_scale_live_reading').show().html(
                    '<span class="text-success font-weight-bold"><i class="feather icon-check mr-1"></i>Serial scale connected at ' + baud + ' baud. Reading weight...</span>'
                );
                PosnicPro.alert('success', 'Scale connected successfully via Web Serial!');
            } catch (err) {
                if (err.name !== 'NotFoundError') {
                    PosnicPro.alert('error', 'Scale connection error: ' + (err.message || err));
                }
            }
        });
    }

    // Public API
    PosnicPro.browserHardware = {
        getSettings: getSettings,
        saveSettings: saveSettings,
        render: render,
        isAutoPrintEnabled: function () {
            return getSettings().auto_print !== false;
        },
        getPaperSize: function () {
            return getSettings().paper_size || '80mm';
        },
        getPrintMode: function () {
            return getSettings().print_mode || 'dialog';
        },
        printWebUsbReceipt: async function (receiptBytes) {
            return sendRawUsb(receiptBytes);
        }
    };

    // Auto-hook on hash changes to settings/hardware
    $(window).on('hashchange', function () {
        if (window.location.hash.indexOf('settings/hardware') !== -1) {
            setTimeout(function () {
                var host = $('[data-desktop-page="hardware"]');
                if (host.length) {
                    render(host);
                }
            }, 50);
        }
    });

    // Also listen to tab activation
    $(document).on('shown.bs.tab', '#v-pills-hardware-tab, #manage_sec_hardware', function () {
        setTimeout(function () {
            var host = $('[data-desktop-page="hardware"]');
            if (host.length) {
                render(host);
            }
        }, 50);
    });

})(window, window.jQuery || window.$);
