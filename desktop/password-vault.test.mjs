import test from 'node:test';import assert from 'node:assert/strict';import {createPasswordVault,isPasswordVault} from './password-vault.mjs';
test('password vault seals tokens and restores only with the same password and actor',()=>{
 const p='synthetic-test-password',actor='staff-test',token='synthetic-refresh-token';
 const a=createPasswordVault(p,actor),cipher=a.seal(token);assert.ok(isPasswordVault(cipher));assert.ok(!cipher.includes(token));assert.notEqual(a.seal(token),cipher);
 const b=createPasswordVault(p,actor,cipher);assert.equal(b.open(cipher),token);
 const bad=createPasswordVault('wrong-password',actor,cipher);assert.equal(bad.open(cipher),null);
 const other=createPasswordVault(p,'other-actor',cipher);assert.equal(other.open(cipher),null);
 const tampered=cipher.slice(0,-2)+(cipher.endsWith('00')?'01':'00');assert.equal(b.open(tampered),null);
 for(const x of [a,b,bad,other])x.dispose();
});
