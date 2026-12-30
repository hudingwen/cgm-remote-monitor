'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const ejs = require('ejs');
const should = require('should');
const consts = require('../lib/constants');

describe('custom features (v15.0.9 upgrade verification)', function () {

  describe('MIN_PASSPHRASE_LENGTH = 5', function () {
    it('sets MIN_PASSPHRASE_LENGTH to 5 and keeps v15.0.9 MMOL_TO_MGDL', function () {
      consts.MIN_PASSPHRASE_LENGTH.should.equal(5);
      consts.MMOL_TO_MGDL.should.equal(18.01559);
    });

    it('enclave accepts 5-char API key and rejects 4-char API key', function () {
      const enclave = require('../lib/server/enclave')();
      enclave.setApiKey('1234');
      enclave.isApiKeySet().should.equal(false);
      enclave.setApiKey('12345');
      enclave.isApiKeySet().should.equal(true);
    });
  });

  describe('maker.js custom PUSH_URL + v15.0.9 English level keys', function () {
    let stub;
    let port;
    let hits;
    let savedPushUrl;
    let savedUid;

    before(function (done) {
      savedPushUrl = process.env.PUSH_URL;
      savedUid = process.env.uid;
      hits = [];
      stub = http.createServer(function (req, res) {
        hits.push(req.url);
        res.end('ok');
      });
      stub.listen(0, '127.0.0.1', function () {
        port = stub.address().port;
        done();
      });
    });

    after(function (done) {
      if (savedPushUrl === undefined) delete process.env.PUSH_URL;
      else process.env.PUSH_URL = savedPushUrl;
      if (savedUid === undefined) delete process.env.uid;
      else process.env.uid = savedUid;
      stub.close(done);
    });

    beforeEach(function () {
      hits = [];
    });

    it('supports value1..value10 in valuesToQuery and null env guard', function () {
      const nullMaker = require('../lib/plugins/maker')(null);
      should.not.exist(nullMaker);

      const maker = require('../lib/plugins/maker')({ extendedSettings: { maker: { key: 'k1' } } });
      const query = maker.valuesToQuery({ value1: 'a', value5: 'b', value10: 'c' });
      query.should.equal('?value1=a&value5=b&value10=c');
    });

    it('sends to PUSH_URL with value3/value4/value5 and resets event fields while using English level names on zh_CN', function (done) {
      process.env.PUSH_URL = 'http://127.0.0.1:' + port + '/push';
      process.env.uid = 'user-42';

      const levels = require('../lib/levels');
      const language = require('../lib/language')();
      language.set('zh_CN');
      language.loadLocalization(fs);
      const prevTranslate = levels.translate;
      levels.translate = language.translate;

      const env = require('../lib/server/env')();
      env.extendedSettings = { maker: { key: 'k1' } };
      const ctx = { levels: levels, language: language };
      ctx.notifications = require('../lib/notifications')(env, ctx);
      ctx.maker = require('../lib/plugins/maker')(env);
      ctx.pushnotify = require('../lib/server/pushnotify')(env, ctx);

      ctx.pushnotify.emitNotification({
        level: levels.WARN,
        title: '警告 LOW',
        message: 'BG Now: 3.5 mmol/L',
        eventName: 'low',
        group: 'default',
        plugin: { name: 'simplealarms' }
      });

      setTimeout(function () {
        levels.translate = prevTranslate;
        try {
          hits.length.should.equal(3);
          const first = new URL('http://127.0.0.1' + hits[0]).searchParams;
          first.get('value1').should.equal('警告 LOW');
          first.get('value3').should.equal('low');
          first.get('value4').should.equal('user-42');
          first.get('value5').should.equal('ns-event');

          const second = new URL('http://127.0.0.1' + hits[1]).searchParams;
          should.not.exist(second.get('value1'));
          second.get('value5').should.equal('ns-warning');

          const third = new URL('http://127.0.0.1' + hits[2]).searchParams;
          third.get('value5').should.equal('ns-warning-low');
          done();
        } catch (err) {
          done(err);
        }
      }, 250);
    });
  });

  describe('entries.js date priority, safe sgv rounding, and KEEP_PUSH', function () {
    let stub;
    let port;
    let keepHits;
    let savedKeep;
    let savedPushUrl;
    let savedUid;
    let savedLastUpdate;

    before(function (done) {
      savedKeep = process.env.KEEP_PUSH;
      savedPushUrl = process.env.PUSH_URL;
      savedUid = process.env.uid;
      savedLastUpdate = process.lastUpdateTime;
      keepHits = [];
      stub = http.createServer(function (req, res) {
        keepHits.push(req.url);
        res.end('ok');
      });
      stub.listen(0, '127.0.0.1', function () {
        port = stub.address().port;
        done();
      });
    });

    after(function (done) {
      if (savedKeep === undefined) delete process.env.KEEP_PUSH;
      else process.env.KEEP_PUSH = savedKeep;
      if (savedPushUrl === undefined) delete process.env.PUSH_URL;
      else process.env.PUSH_URL = savedPushUrl;
      if (savedUid === undefined) delete process.env.uid;
      else process.env.uid = savedUid;
      process.lastUpdateTime = savedLastUpdate;
      stub.close(done);
    });

    function createMockEntries () {
      const bulkOpsCaptured = [];
      const ctx = {
        purifier: { purifyObject: function (obj) { return obj; } },
        bus: { emit: function () {} },
        ddata: { processRawDataForRuntime: function (d) { return d; } },
        store: {
          collection: function () {
            return {
              bulkWrite: async function (ops) {
                bulkOpsCaptured.push(...ops);
                return { upsertedIds: {} };
              },
              find: function () {
                return { toArray: async function () { return []; } };
              }
            };
          }
        }
      };
      const entries = require('../lib/server/entries')({ entries_collection: 'entries', uuidHandling: true }, ctx);
      return { entries, bulkOpsCaptured };
    }

    it('prefers doc.date over broken doc.dateString, falls back to doc.dateString, and rounds sgv without NaN on mbg', async function () {
      delete process.env.KEEP_PUSH;
      const { entries } = createMockEntries();

      const validEpoch = Date.UTC(2025, 0, 15, 8, 30, 0);
      const docs = [
        { type: 'sgv', sgv: 126.6, date: validEpoch, dateString: 'invalid-date-string' },
        { type: 'sgv', sgv: '108.4', date: 'bad-date', dateString: '2025-02-01T10:00:00.000+08:00' },
        { type: 'sgv', sgv: 95.2, date: 0, dateString: '2025-03-01T10:00:00.000+08:00' },
        { type: 'mbg', mbg: 115, date: validEpoch }
      ];

      const result = await new Promise(function (resolve, reject) {
        entries.create(docs, function (err, res) {
          if (err) return reject(err);
          resolve(res);
        });
      });

      result[0].sysTime.should.equal('2025-01-15T08:30:00.000Z');
      result[0].sgv.should.equal(127);

      result[1].sysTime.should.equal('2025-02-01T02:00:00.000Z');
      result[1].utcOffset.should.equal(480);
      result[1].sgv.should.equal(108);

      result[2].sysTime.should.equal('2025-03-01T02:00:00.000Z');
      result[2].utcOffset.should.equal(480);
      result[2].sgv.should.equal(95);

      should.not.exist(result[3].sgv);
    });

    it('does not trigger KEEP_PUSH when KEEP_PUSH is false/0/off and appends with & when PUSH_URL has query', function (done) {
      keepHits = [];
      delete process.lastUpdateTime;
      process.env.KEEP_PUSH = 'false';
      process.env.PUSH_URL = 'http://127.0.0.1:' + port + '/keep?token=abc';
      process.env.uid = 'u-keep2';

      const { entries } = createMockEntries();

      entries.create([{ type: 'sgv', sgv: 180, date: Date.now() }], function (err) {
        if (err) return done(err);

        process.env.KEEP_PUSH = 'true';
        entries.create([{ type: 'sgv', sgv: 180.1559, date: Date.now() }], function (err2) {
          if (err2) return done(err2);

          setTimeout(function () {
            try {
              keepHits.length.should.equal(1);
              const parsed = new URL('http://127.0.0.1' + keepHits[0]);
              parsed.searchParams.get('token').should.equal('abc');
              parsed.searchParams.get('value5').should.equal('ns-keep');
              done();
            } catch (e) {
              done(e);
            }
          }, 200);
        });
      });
    });

    it('sends KEEP_PUSH with v15.0.9 MMOL_TO_MGDL (18.01559) and skips non-sgv batches', function (done) {
      keepHits = [];
      delete process.lastUpdateTime;
      process.env.KEEP_PUSH = 'true';
      process.env.PUSH_URL = 'http://127.0.0.1:' + port + '/keep';
      process.env.uid = 'u-keep';

      const { entries } = createMockEntries();

      // Batch with only mbg should not trigger keep push
      entries.create([{ type: 'mbg', mbg: 100, date: Date.now() }], function (err) {
        if (err) return done(err);

        // Batch with sgv should trigger keep push
        entries.create([{ type: 'sgv', sgv: 180.1559, date: Date.now() }], function (err2) {
          if (err2) return done(err2);

          setTimeout(function () {
            try {
              keepHits.length.should.equal(1);
              const params = new URL('http://127.0.0.1' + keepHits[0]).searchParams;
              params.get('value1').should.equal('血糖持续监测');
              params.get('value2').should.equal('10.0 mmol/L');
              params.get('value3').should.equal('keep');
              params.get('value4').should.equal('u-keep');
              params.get('value5').should.equal('ns-keep');
              done();
            } catch (e) {
              done(e);
            }
          }, 200);
        });
      });
    });
  });

  describe('loop.js Chinese labels & zh_CN translation', function () {
    it('localizes loop careportal display names while preserving English val keys', function () {
      const loop = require('../lib/plugins/loop')({
        language: { translate: function (s) { return s; } },
        levels: require('../lib/levels')
      });
      const types = loop.getEventTypes({
        settings: { units: 'mmol' },
        data: { profile: { data: [{ loopSettings: { overridePresets: [] } }] } }
      });
      const byVal = {};
      types.forEach(function (t) { byVal[t.val] = t.name; });

      byVal['Temporary Override'].should.equal('远程临时覆盖');
      byVal['Temporary Override Cancel'].should.equal('取消远程临时覆盖');
      byVal['Remote Carbs Entry'].should.equal('远程添加碳水');
      byVal['Remote Bolus Entry'].should.equal('远程大剂量功能');
    });

    it('keeps customized zh_CN translation for Check BG, time to bolus?', function () {
      const zh = require('../translations/zh_CN.json');
      zh['Check BG, time to bolus?'].should.equal('测量血糖，血糖异常');
    });
  });

  describe('white-label EJS templates', function () {
    let savedName;
    let savedLogo;

    beforeEach(function () {
      savedName = process.env.name;
      savedLogo = process.env.logo;
      process.env.name = 'CustomTestNS';
      process.env.logo = 'https://cdn.example.com/logo.png';
    });

    afterEach(function () {
      if (savedName === undefined) delete process.env.name;
      else process.env.name = savedName;
      if (savedLogo === undefined) delete process.env.logo;
      else process.env.logo = savedLogo;
    });

    it('renders process.env.name across views including frame.html and apple-mobile-web-app-title', function () {
      const viewsDir = path.resolve(__dirname, '../views');
      const indexHtml = fs.readFileSync(path.join(viewsDir, 'index.html'), 'utf8');
      indexHtml.should.containEql("<title><%= process.env.name || 'Nightscout' %></title>");
      indexHtml.should.containEql("<meta name=\"apple-mobile-web-app-title\" content=\"<%= process.env.name || 'Nightscout' %>\">");
      indexHtml.should.containEql('<li data-hours="48">48</li>');

      const frameRendered = ejs.render(
        fs.readFileSync(path.join(viewsDir, 'frame.html'), 'utf8'),
        { settings: {} }
      );
      frameRendered.should.containEql('<title>CustomTestNS</title>');

      delete process.env.name;
      const frameFallback = ejs.render(
        fs.readFileSync(path.join(viewsDir, 'frame.html'), 'utf8'),
        { settings: {} }
      );
      frameFallback.should.containEql('<title>Nightscout</title>');
      process.env.name = 'CustomTestNS';

      const toolbarRendered = ejs.render(
        fs.readFileSync(path.join(viewsDir, 'partials/toolbar.ejs'), 'utf8'),
        { type: 'index', title: '' }
      );
      toolbarRendered.should.containEql('https://cdn.example.com/logo.png');
      toolbarRendered.should.containEql('CustomTestNS');
      toolbarRendered.should.containEql('id="myExpire"');

      indexHtml.should.containEql('Copyright © <%= new Date().getFullYear() %>');
      indexHtml.should.containEql('id="alarm-sound-enabled-browser"');
    });
  });

  describe('alarmSoundEnabled toggle & restored official audio files', function () {
    it('defaults alarmSoundEnabled to false and supports ALARM_SOUND_ENABLED env override', function () {
      const settings = require('../lib/settings')();
      settings.enable = '';
      settings.alarmSoundEnabled.should.equal(false);

      const saved = process.env.ALARM_SOUND_ENABLED;
      process.env.ALARM_SOUND_ENABLED = 'true';
      try {
        const env = require('../lib/server/env')();
        env.settings.alarmSoundEnabled.should.equal(true);
      } finally {
        if (saved === undefined) delete process.env.ALARM_SOUND_ENABLED;
        else process.env.ALARM_SOUND_ENABLED = saved;
      }
    });

    it('provides Enable Alarm Sound translations in en, zh_CN, and zh_TW', function () {
      require('../translations/en/en.json')['Enable Alarm Sound'].should.equal('Enable Alarm Sound');
      require('../translations/zh_CN.json')['Enable Alarm Sound'].should.equal('启用报警声音');
      require('../translations/zh_TW.json')['Enable Alarm Sound'].should.equal('啟用警報聲音');
    });

    it('restores official non-silent audio files from v15.0.9', function () {
      const audioDir = path.resolve(__dirname, '../static/audio');
      fs.statSync(path.join(audioDir, 'alarm.mp3')).size.should.equal(65875);
      fs.statSync(path.join(audioDir, 'alarm.ogg')).size.should.equal(157050);
      fs.statSync(path.join(audioDir, 'alarm2.mp3')).size.should.equal(70559);
      fs.statSync(path.join(audioDir, 'alarm2.ogg')).size.should.equal(145135);
    });
  });

  describe('preCheckUrl status exposure', function () {
    let savedName;
    let savedUid;
    let savedPreCheckUrl;

    beforeEach(function () {
      savedName = process.env.name;
      savedUid = process.env.uid;
      savedPreCheckUrl = process.env.preCheckUrl;
    });

    afterEach(function () {
      if (savedName === undefined) delete process.env.name;
      else process.env.name = savedName;
      if (savedUid === undefined) delete process.env.uid;
      else process.env.uid = savedUid;
      if (savedPreCheckUrl === undefined) delete process.env.preCheckUrl;
      else process.env.preCheckUrl = savedPreCheckUrl;
    });

    it('exposes name (with fallback), uid, and preCheckUrl in /status.json', function (done) {
      const express = require('express');
      const supertest = require('supertest');
      const statusRoute = require('../lib/api/status');
      const settings = require('../lib/settings')();
      settings.enable = '';

      process.env.name = 'ExpireBrand';
      process.env.uid = 'u-expire-1';
      process.env.preCheckUrl = 'https://billing.example.com/check';

      const app = express();
      app.set('name', 'nightscout');
      app.set('version', '15.0.9');
      app.enable('api');
      app.extendedClientSettings = {};

      const env = { settings: settings, extendedSettings: {}, trustProxy: '' };
      const ctx = {
        authorization: {
          authorize: function () { return null; },
          isPermitted: function () { return function (req, res, next) { next(); }; }
        },
        runtimeState: {}
      };
      const wares = {
        sendJSONStatus: function (req, res, next) {
          res.sendJSONStatus = function (r, code, data) { r.status(code).json(data); };
          next();
        },
        extensions: function () {
          return function (req, res, next) {
            if (req.url.endsWith('.json')) {
              req.url = req.url.replace(/\.json$/, '');
              req.headers.accept = 'application/json';
            }
            next();
          };
        }
      };
      app.use(statusRoute(app, wares, env, ctx));

      supertest(app)
        .get('/status.json')
        .expect(200)
        .end(function (err, res) {
          if (err) return done(err);
          try {
            res.body.name.should.equal('ExpireBrand');
            res.body.uid.should.equal('u-expire-1');
            res.body.preCheckUrl.should.equal('https://billing.example.com/check');
            done();
          } catch (e) {
            done(e);
          }
        });
    });
  });
});
