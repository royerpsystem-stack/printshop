// Print Shop (no Google Sheet). Add the "Drive API" service, run setup() once, deploy as Web app.
const P = PropertiesService.getScriptProperties();

function setup() {
  if (!P.getProperty('FOLDER')) P.setProperty('FOLDER', DriveApp.createFolder('PrintShop Files').getId());
  if (!P.getProperty('PASS')) P.setProperty('PASS', Utilities.getUuid().slice(0, 10));
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('cleanup').timeBased().everyHours(1).create();
  Logger.log('Admin password: ' + P.getProperty('PASS'));
}

const cfg_ = () => JSON.parse(P.getProperty('CFG') || '{"shop":"My Print Shop","bw":2,"color":10,"upi":""}');
const orders_ = () => Object.entries(P.getProperties()).filter(e => e[0].indexOf('O_') === 0).map(e => JSON.parse(e[1]));
const day_ = () => Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
const data_ = id => {
  const b = DriveApp.getFileById(id).getBlob();
  return 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes());
};
// permanent delete, so nothing piles up in Drive or its Trash
const wipe_ = id => { try { Drive.Files.remove(id); } catch (e) { console.error(e); } };

function save_(data, name) {
  const m = String(data).match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+\/=]+)$/);
  if (!m || m[2].length > 2000000) throw new Error('File sahi nahi hai ya bahut badi hai');
  return DriveApp.getFolderById(P.getProperty('FOLDER'))
    .createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name)).getId();
}
function drop_(o) {
  o.files.concat(o.shot || []).forEach(wipe_);
  P.deleteProperty('O_' + o.id);
}
// orders left unprinted are removed after 24 hours
function cleanup() {
  orders_().filter(o => Date.now() - o.at > 86400000).forEach(drop_);
}

function doPost(e) {
  let out;
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.action === 'config') {
      const c = cfg_();
      c.qrData = c.qr ? data_(c.qr) : '';
      out = c;
    } else {
      if (d.action !== 'order' && d.pass !== P.getProperty('PASS')) throw new Error('Galat password');
      const lock = LockService.getScriptLock();
      lock.waitLock(30000);
      try { out = d.action === 'order' ? order_(d) : admin_(d); }
      finally { lock.releaseLock(); }
    }
    out = { ok: true, data: out };
  } catch (err) {
    out = { ok: false, error: err.message };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function order_(d) {
  const pages = d.pages || [], copies = Math.floor(Number(d.copies));
  if (!pages.length || pages.length > 20 || !(copies >= 1 && copies <= 50)) throw new Error('1-20 pages aur 1-50 copy hi bhejein');
  if (d.pay !== 'Cash' && !d.shot) throw new Error('Payment screenshot lagayein');
  if (orders_().length >= 100) throw new Error('Queue full hai, dukandar se baat karein');
  const c = cfg_(), id = 'P' + Utilities.getUuid().slice(0, 6).toUpperCase();
  const o = {
    id: id, at: Date.now(), name: String(d.name || '').slice(0, 40), mobile: String(d.mobile || '').slice(0, 10),
    copies: copies, color: d.color ? 'Colour' : 'B&W', mode: d.pay === 'Cash' ? 'Cash' : 'UPI', paid: false,
    amount: pages.length * copies * Number(d.color ? c.color : c.bw),
    files: pages.map((p, i) => save_(p, id + '_' + i)),
    shot: d.pay === 'Cash' ? '' : save_(d.shot, id + '_pay')
  };
  P.setProperty('O_' + id, JSON.stringify(o));
  return { id: id, amount: o.amount };
}

function admin_(d) {
  if (d.action === 'save') {
    const c = cfg_();
    Object.assign(c, { shop: d.shop, bw: Number(d.bw), color: Number(d.color), upi: d.upi });
    if (d.qr) { if (c.qr) wipe_(c.qr); c.qr = save_(d.qr, 'upi_qr'); }
    P.setProperty('CFG', JSON.stringify(c));
    return true;
  }
  const o = d.id && orders_().find(x => x.id === d.id);
  if (d.id && !o) throw new Error('Order nahi mila');
  if (d.action === 'files') return o.files.map(data_);
  if (d.action === 'shot') return data_(o.shot);
  if (d.action === 'paid' && !o.paid) {
    o.paid = true;
    P.setProperty('O_' + o.id, JSON.stringify(o));
    const k = 'T_' + day_();
    P.setProperty(k, String(Number(P.getProperty(k) || 0) + o.amount));
  }
  if (d.action === 'done' || d.action === 'delete') drop_(o);
  return {
    config: cfg_(), today: Number(P.getProperty('T_' + day_()) || 0),
    orders: orders_().sort((a, b) => a.at - b.at)
  };
}
