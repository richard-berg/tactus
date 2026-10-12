import { runRule } from '../rule-tester.ts';
import rule from './no-raw-http.ts';

const error = (api: string) => ({ messageId: 'rawHttp', data: { api } });
const untracked = (module: string) => ({
  messageId: 'untracked',
  data: { module },
});

runRule('no-raw-http', rule, {
  valid: [
    'guarded.fetch(url);',
    'client.get(url);',
    'const o = { fetch: 1 };',
    'function f(fetch: (u: string) => void) { fetch("x"); }',
    "import { createServer } from 'node:http';",
    "import http from 'node:http'; http.createServer();",
    "import * as https from 'https'; https.Agent;",
    "import type { RequestOptions } from 'node:http';",
    "import { type RequestOptions } from 'node:http';",
    "import type { AxiosResponse } from 'axios';",
    "import { isIP } from 'node:net';",
    "const { createServer } = require('node:http');",
    "const http = require('http'); http.createServer();",
    "require('node:http').createServer();",
    "export { createServer } from 'node:http';",
    "import { readFile } from 'node:fs';",
    "import x from 'requestly';",
  ],
  invalid: [
    { code: 'fetch(url);', errors: [error('fetch')] },
    { code: 'const f = fetch;', errors: [error('fetch')] },
    { code: 'globalThis.fetch(url);', errors: [error('fetch')] },
    { code: 'window.fetch(url);', errors: [error('fetch')] },
    { code: 'new XMLHttpRequest();', errors: [error('XMLHttpRequest')] },
    { code: 'new WebSocket(url);', errors: [error('WebSocket')] },
    { code: 'new EventSource(url);', errors: [error('EventSource')] },
    {
      code: "import { request } from 'node:http';",
      errors: [error('http.request')],
    },
    { code: "import { get as g } from 'https';", errors: [error('https.get')] },
    {
      code: "import http from 'node:http'; http.request(u);",
      errors: [error('http.request')],
    },
    {
      code: "import * as https from 'node:https'; https.get(u);",
      errors: [error('https.get')],
    },
    {
      code: "import * as http from 'node:http'; http[name](u);",
      errors: [error('http.[computed]')],
    },
    {
      code: "import http from 'node:http'; const { request } = http;",
      errors: [error('http.request')],
    },
    {
      code: "import { connect } from 'node:http2';",
      errors: [error('http2.connect')],
    },
    {
      code: "import net from 'node:net'; net.connect(80, h);",
      errors: [error('net.connect')],
    },
    {
      code: "import { createConnection } from 'net';",
      errors: [error('net.createConnection')],
    },
    {
      code: "import { Socket } from 'node:net';",
      errors: [error('net.Socket')],
    },
    {
      code: "import { connect } from 'node:tls';",
      errors: [error('tls.connect')],
    },
    {
      code: "import dgram from 'node:dgram';",
      errors: [error("'node:dgram'")],
    },
    { code: "import { request } from 'undici';", errors: [error("'undici'")] },
    { code: "import axios from 'axios';", errors: [error("'axios'")] },
    { code: "import got from 'got';", errors: [error("'got'")] },
    {
      code: "import fetch from 'node-fetch';",
      errors: [error("'node-fetch'")],
    },
    { code: "import ky from 'ky';", errors: [error("'ky'")] },
    {
      code: "import superagent from 'superagent';",
      errors: [error("'superagent'")],
    },
    { code: "import needle from 'needle';", errors: [error("'needle'")] },
    { code: "import request from 'request';", errors: [error("'request'")] },
    { code: "import phin from 'phin';", errors: [error("'phin'")] },
    {
      code: "import 'axios/dist/node/axios.cjs';",
      errors: [error("'axios/dist/node/axios.cjs'")],
    },
    { code: "export { default } from 'axios';", errors: [error("'axios'")] },
    {
      code: "export * from 'node:http';",
      errors: [error("export * from 'node:http'")],
    },
    {
      code: "export { request } from 'node:http';",
      errors: [error('http.request')],
    },
    { code: "await import('undici');", errors: [error("'undici'")] },
    { code: "await import('node:http');", errors: [untracked('node:http')] },
    { code: "const axios = require('axios');", errors: [error("'axios'")] },
    {
      code: "const { get } = require('node:https');",
      errors: [error('https.get')],
    },
    {
      code: "const http = require('http'); http.get(u);",
      errors: [error('http.get')],
    },
    {
      code: "require('node:http').request(u);",
      errors: [error('http.request')],
    },
    { code: "wrap(require('node:http'));", errors: [untracked('node:http')] },
  ],
});
