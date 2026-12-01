(function() {
  'use strict';

  var shopify = {
    settings: null,

    init: function() {
      // Set webhook URL based on current host
      var webhookInput = document.getElementById('shopify_webhook_url');
      if (webhookInput) {
        webhookInput.value = window.location.origin + '/api/shopify/webhook/orders-create';
      }
    },

    showDataTablePage: function() {
      if (window.PosnicPro && window.PosnicPro.HideSideBarModal) {
        window.PosnicPro.HideSideBarModal();
      }
      $('body').removeClass('sidebar-mobile-open toggle-menu');
      $('#sidebar_mobile_backdrop, .sidebar-mobile-backdrop').hide().removeClass('show');
      $('.menu-hamburger img.menu-hamburger-close').hide();
      $('.menu-hamburger img.menu-hamburger-collapse').show();
      $('.vertical-layout').removeClass('toggle-menu');
      $('.nav-link-active, .tab-pane-active, .dropdown-item').removeClass('active');
      $('.vertical-menu li a').removeClass('active');
      $('#v-pills-manage-tab').addClass('active');
      $('#v-pills-manage').addClass('show active');
      $('#manage_sec_shopify').addClass('active');

      $('.page_loader, #osk-container').hide();
      $('#shopify').show();

      shopify.init();
      shopify.loadSettings();
      shopify.loadOrdersAnalytics();
    },

    showAlert: function(msg, type) {
      var el = $('#shopify_alert');
      el.removeClass('alert-success alert-danger alert-warning alert-info')
        .addClass('alert-' + (type || 'info'))
        .html(msg)
        .fadeIn();
      setTimeout(function() { el.fadeOut(); }, 6000);
    },

    loadSettings: function() {
      $('#shopify_status_badge').text('● Loading...').attr('class', 'badge badge-secondary p-2');

      $.ajax({
        url: '/api/shopify/settings',
        method: 'GET',
        success: function(res) {
          if (res && res.type === 'success' && res.data) {
            shopify.settings = res.data;
            $('#shopify_shop_domain').val(res.data.shopDomain || '');
            if (res.data.accessTokenMasked) {
              $('#shopify_access_token').val('').attr('placeholder', res.data.accessTokenMasked);
              $('#shopify_token_hint').html('<span class="text-success">✔ Access Token is saved and active.</span> Enter a new token only to replace it.');
            } else {
              $('#shopify_access_token').val('').attr('placeholder', 'shpat_xxxxxxxxxxxxxxxxxxxxxxxxxxxx');
              $('#shopify_token_hint').text('Admin API access token generated from Shopify Admin → Settings → Apps → Develop apps.');
            }

            $('#shopify_auto_sync').prop('checked', res.data.autoSync !== false);

            if (res.data.configured) {
              $('#shopify_status_badge').text('● Configured').attr('class', 'badge badge-success p-2');
              shopify.fetchLocations(res.data.locationId);
            } else {
              $('#shopify_status_badge').text('● Not Configured').attr('class', 'badge badge-warning p-2');
            }

            if (res.data.lastSyncAt) {
              var d = new Date(res.data.lastSyncAt);
              $('#shopify_last_sync_text').text(d.toLocaleString());
            } else {
              $('#shopify_last_sync_text').text('Never');
            }

            if (res.data.lastSyncStats) {
              var s = res.data.lastSyncStats;
              $('#shopify_last_sync_stats').text(s.imported + ' added, ' + s.updated + ' updated (' + s.total + ' total)');
            } else {
              $('#shopify_last_sync_stats').text('—');
            }
          }
        },
        error: function() {
          $('#shopify_status_badge').text('● Connection Error').attr('class', 'badge badge-danger p-2');
        }
      });
    },

    saveSettings: function() {
      var domain = $('#shopify_shop_domain').val().trim();
      var token = $('#shopify_access_token').val().trim();
      var locId = $('#shopify_location_select').val();
      var locName = $('#shopify_location_select option:selected').text();
      var autoSync = $('#shopify_auto_sync').is(':checked');

      if (!domain) {
        shopify.showAlert('Please enter your Shopify Store Domain.', 'warning');
        return;
      }

      var btn = $('#shopify_btn_save');
      btn.prop('disabled', true).html('<i class="feather icon-loader mr-1"></i>Saving...');

      $.ajax({
        url: '/api/shopify/settings',
        method: 'POST',
        contentType: 'application/json',
        data: JSON.stringify({
          shopDomain: domain,
          accessToken: token,
          locationId: locId,
          locationName: locName,
          autoSync: autoSync
        }),
        success: function() {
          btn.prop('disabled', false).html('<i class="feather icon-save mr-1"></i>Save Settings');
          shopify.showAlert('Shopify settings saved successfully!', 'success');
          shopify.loadSettings();
        },
        error: function(err) {
          btn.prop('disabled', false).html('<i class="feather icon-save mr-1"></i>Save Settings');
          var msg = (err.responseJSON && err.responseJSON.message) || 'Failed to save settings.';
          shopify.showAlert(msg, 'danger');
        }
      });
    },

    testConnection: function() {
      var domain = $('#shopify_shop_domain').val().trim();
      var token = $('#shopify_access_token').val().trim();

      var btn = $('#shopify_btn_test');
      btn.prop('disabled', true).html('<i class="feather icon-loader mr-1"></i>Testing...');

      $.ajax({
        url: '/api/shopify/test',
        method: 'POST',
        contentType: 'application/json',
        data: JSON.stringify({ shopDomain: domain, accessToken: token }),
        success: function(res) {
          btn.prop('disabled', false).html('<i class="feather icon-check-circle mr-1"></i>Test Connection');
          $('#shopify_status_badge').text('● Connected (' + res.data.name + ')').attr('class', 'badge badge-success p-2');
          shopify.showAlert('Connection verified! Connected to ' + res.data.name + ' (' + res.data.currency + ')', 'success');
          shopify.fetchLocations();
        },
        error: function(err) {
          btn.prop('disabled', false).html('<i class="feather icon-check-circle mr-1"></i>Test Connection');
          $('#shopify_status_badge').text('● Connection Failed').attr('class', 'badge badge-danger p-2');
          var msg = (err.responseJSON && err.responseJSON.message) || 'Failed to connect to Shopify.';
          shopify.showAlert(msg, 'danger');
        }
      });
    },

    fetchLocations: function(selectedId) {
      $.ajax({
        url: '/api/shopify/locations',
        method: 'GET',
        success: function(res) {
          if (res && res.type === 'success' && Array.isArray(res.data)) {
            var sel = $('#shopify_location_select');
            sel.empty().append('<option value="">-- Select Location --</option>');
            res.data.forEach(function(loc) {
              var opt = $('<option></option>').val(loc.id).text(loc.name + (loc.address ? ' (' + loc.address + ')' : ''));
              sel.append(opt);
            });
            if (selectedId) {
              sel.val(selectedId);
            }
          }
        }
      });
    },

    syncProducts: function() {
      var btn = $('#shopify_btn_sync');
      btn.prop('disabled', true).html('<i class="feather icon-loader mr-2"></i>Syncing Products from Shopify...');

      $.ajax({
        url: '/api/shopify/sync-products',
        method: 'POST',
        success: function(res) {
          btn.prop('disabled', false).html('<i class="feather icon-download-cloud mr-2"></i>Sync Products Now');
          shopify.showAlert(res.message || 'Products synced successfully!', 'success');
          shopify.loadSettings();
        },
        error: function(err) {
          btn.prop('disabled', false).html('<i class="feather icon-download-cloud mr-2"></i>Sync Products Now');
          var msg = (err.responseJSON && err.responseJSON.message) || 'Sync failed. Make sure Shopify credentials are saved.';
          shopify.showAlert(msg, 'danger');
        }
      });
    },

    toggleTokenVisibility: function() {
      var inp = document.getElementById('shopify_access_token');
      var eye = document.getElementById('shopify_token_eye');
      if (inp.type === 'password') {
        inp.type = 'text';
        eye.className = 'feather icon-eye-off';
      } else {
        inp.type = 'password';
        eye.className = 'feather icon-eye';
      }
    },

    copyWebhook: function() {
      var copyText = document.getElementById('shopify_webhook_url');
      copyText.select();
      copyText.setSelectionRange(0, 99999);
      navigator.clipboard.writeText(copyText.value).then(function() {
        shopify.showAlert('Webhook URL copied to clipboard!', 'info');
      });
    },

    loadOrdersAnalytics: function() {
      $.ajax({
        url: '/api/shopify/orders-analytics',
        method: 'GET',
        success: function(res) {
          if (res && res.type === 'success' && res.data) {
            var d = res.data;
            $('#shopify_stat_total_sales').text('₹' + Number(d.totalSales || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
            $('#shopify_stat_orders_count').text((d.totalOrders || 0) + ' Total Orders');
            $('#shopify_stat_paid_sales').text('₹' + Number(d.paidSales || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
            $('#shopify_stat_paid_count').text((d.paidOrders || 0) + ' Paid Orders');
            $('#shopify_stat_pending_sales').text('₹' + Number(d.pendingSales || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
            $('#shopify_stat_pending_count').text((d.pendingOrders || 0) + ' Pending / COD Orders');
            $('#shopify_stat_aov').text('₹' + Number(d.averageOrderValue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

            var tbody = $('#shopify_recent_orders_body');
            tbody.empty();

            var list = d.recentOrders || [];
            if (list.length === 0) {
              tbody.html('<tr><td colspan="7" class="text-center py-4 text-muted">No Shopify orders synced yet. Click "Sync Orders Now" above.</td></tr>');
              return;
            }

            list.forEach(function(o) {
              var dateStr = o.date ? new Date(o.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
              var payBadge = o.payment_status === 'Paid'
                ? '<span class="badge badge-success px-2 py-1">Paid</span>'
                : (o.payment_status === 'Refunded'
                  ? '<span class="badge badge-danger px-2 py-1">Refunded</span>'
                  : '<span class="badge badge-warning px-2 py-1">Pending</span>');
              var fulBadge = o.fulfillment_status === 'fulfilled'
                ? '<span class="badge badge-info px-2 py-1">Fulfilled</span>'
                : '<span class="badge badge-secondary px-2 py-1">Unfulfilled</span>';

              var row = $('<tr></tr>');
              row.append($('<td></td>').html('<strong>' + (o.sales_id || ('#' + o.order_id)) + '</strong>'));
              row.append($('<td></td>').text(dateStr));
              row.append($('<td></td>').html('<div>' + (o.customer_name || 'Online Customer') + '</div><small class="text-muted">' + (o.customer_phone || '') + '</small>'));
              row.append($('<td></td>').html('<div style="max-width:240px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="' + (o.items_summary || '') + '">' + (o.items_summary || '1 Item') + '</div><small class="text-muted">' + (o.items_count || 1) + ' item(s)</small>'));
              row.append($('<td class="text-right"></td>').html('<strong>₹' + Number(o.sales_total || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '</strong>'));
              row.append($('<td class="text-center"></td>').html(payBadge));
              row.append($('<td class="text-center"></td>').html(fulBadge));
              tbody.append(row);
            });
          }
        },
        error: function() {
          $('#shopify_recent_orders_body').html('<tr><td colspan="7" class="text-center py-4 text-danger">Failed to load Shopify orders analytics.</td></tr>');
        }
      });
    },

    syncOrders: function() {
      var btn = $('#shopify_btn_sync_orders');
      btn.prop('disabled', true).html('<i class="feather icon-loader mr-1"></i>Syncing Orders...');

      $.ajax({
        url: '/api/shopify/sync-orders',
        method: 'POST',
        success: function(res) {
          btn.prop('disabled', false).html('<i class="feather icon-refresh-cw mr-1"></i>Sync Orders Now');
          shopify.showAlert(res.message || 'Orders synced successfully!', 'success');
          shopify.loadOrdersAnalytics();
        },
        error: function(err) {
          btn.prop('disabled', false).html('<i class="feather icon-refresh-cw mr-1"></i>Sync Orders Now');
          var msg = (err.responseJSON && err.responseJSON.message) || 'Orders sync failed.';
          shopify.showAlert(msg, 'danger');
        }
      });
    }
  };

  // Register in global namespace for Crossroads and onclick handlers
  window.PosnicPro = window.PosnicPro || {};
  window.PosnicPro.shopify = shopify;

  // Listen to hash changes for #/shopify or #/settings/shopify
  $(window).on('hashchange', function() {
    var hash = window.location.hash || '';
    if (hash === '#/shopify' || hash === '#/settings/shopify' || hash === '#shopify') {
      shopify.showDataTablePage();
    }
  });

  // If page loaded directly on shopify hash
  $(document).ready(function() {
    var hash = window.location.hash || '';
    if (hash === '#/shopify' || hash === '#/settings/shopify' || hash === '#shopify') {
      shopify.showDataTablePage();
    }
  });

})();
