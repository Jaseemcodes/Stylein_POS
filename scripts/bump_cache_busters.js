const fs = require('fs');

const files = [
    'D:/socially-connect-pos/frontend/public/dashboard.html',
    'D:/socially-connect-pos/api/public/dashboard.html'
];

files.forEach(f => {
    let html = fs.readFileSync(f, 'utf8');
    const t = Date.now();
    // update dashboard.0b5d28cc.css cache buster
    html = html.replace(/dashboard\.0b5d28cc\.css(\?v=\d+)?/g, 'dashboard.0b5d28cc.css?v=' + t);
    // update dashboard.8de0f236.js cache buster
    html = html.replace(/dashboard\.8de0f236\.js(\?v=\d+|\?t=\d+)?/g, 'dashboard.8de0f236.js?v=' + t);
    // update shopify-sync.js cache buster
    html = html.replace(/shopify-sync\.js(\?v=\d+|\?t=\d+)?/g, 'shopify-sync.js?v=' + t);
    fs.writeFileSync(f, html, 'utf8');
    console.log('Cache-busted: ' + f);
});
