"""Exercise the mobile Portal contract over HTTPS against the real consent and package code."""
import json
from pathlib import Path
import shutil
import ssl
import subprocess
import threading
import unittest
from unittest.mock import patch

if __package__:
    from . import test_portal_portable_install as portable, test_addon_confirmation as consent
else:
    import test_portal_portable_install as portable, test_addon_confirmation as consent


@unittest.skipUnless(shutil.which("node"), "Requires the mobile app's Node runtime")
class MobileInstallTests(unittest.TestCase):
    def test_phone_approves_install_disable_and_reenable_over_https(self):
        case = portable.PortableInstallTests()
        self.addCleanup(case.doCleanups)
        case.setUp()
        addon, cs = portable.addon, consent.cs
        cert, key = addon.BASE / "agent.pem", addon.BASE / "agent.key"
        case.f.real_run("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                        "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext",
                        "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        handler = type("TestPortal", (cs.Handler,), dict(token="fixture", mock=False, port=8787))
        server = cs.BoundedThreadingHTTPServer(("127.0.0.1", 0), handler)
        server.socket = tls.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, args=(.05,), daemon=True).start()
        def command(action):
            return cs._portal_fields(addon.status() if action == "status" else addon.apply(action))
        script = """
import * as mobile from './lib/portalAddon.ts';
import https from 'node:https';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
const [port,cert] = process.argv.slice(1);
async function send(cmd,status) {
  const {path,body} = mobile.portalRequest(cmd);
  return new Promise((resolve,reject)=>{
    const data = body && JSON.stringify(body);
    const req = https.request({host:'127.0.0.1',port,path,ca:readFileSync(cert),agent:false,
      method:body?'POST':'GET',headers:{Authorization:'Bearer fixture','Content-Type':'application/json',
      'Content-Length':data?.length??0}},res=>{
        let raw = '';
        res.on('data',d=>raw+=d).on('end',()=>{
          assert.equal(res.statusCode,status);
          const s = mobile.portalStatus(JSON.parse(raw));
          assert.ok(s);
          assert.equal('pin' in s,false);
          resolve(s);
        });
      });
    req.on('error',reject);
    req.end(data);
  });
}
let current = await send(undefined,200);
for(const [enabled,label] of [[true,'Install'],[false,'Disable'],[true,'Enable']]){
  assert.ok(mobile.canManagePortal(current,enabled));
  assert.equal(mobile.portalAction(current,enabled),label);
  const pending=await send({enabled},202);
  assert.ok(mobile.canVerifyPortal(pending));
  assert.equal((await send({pin:'000001'},403)).attempts_remaining,4);
  assert.equal((await send({pin:'004200'},202)).state,'installing');
  for(let n=0;n<100;n++){
    current=await send(undefined,200);
    if(!mobile.portalInProgress(current)) break;
    await wait(50);
  }
  assert.equal(current.state,'approved');
  assert.equal(current.enabled,enabled);
  assert.equal(current.remote_paused,false);
  assert.ok(mobile.portalMessage(current));
}
"""
        with patch.multiple(cs, _ADDON_REQUEST=None, _ADDON_ACTIVE=set(), _ADDON_COOLDOWN=0,
                            _addon_in_use=lambda: False, _portal_command=command), \
                patch.object(cs.secrets, "randbelow", return_value=4200), \
                patch.object(cs, "pair_show_on_box_url") as prompt:
            # Keep timers real on both sides. Only the disposable test agent
            # and the client in this test share the fixed, zero-prefixed PIN.
            root = Path(__file__).resolve().parents[1]
            result = subprocess.run(["node", "--experimental-strip-types", "--input-type=module", "-e",
                                     script, str(server.server_port), cert], cwd=root / "app",
                                    timeout=25, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(prompt.call_count, 3)
            self.assertEqual(case.tiles.count("ensure"), 2)
            self.assertFalse(case.f.active or case.f.enabled)
