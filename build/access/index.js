"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Told = exports.undo = exports.tryAccess = exports.makeLive = exports.draftAccess = exports.lookAtData = void 0;
var look_1 = require("./look");
Object.defineProperty(exports, "lookAtData", { enumerable: true, get: function () { return look_1.lookAtData; } });
var draft_1 = require("./draft");
Object.defineProperty(exports, "draftAccess", { enumerable: true, get: function () { return draft_1.draftAccess; } });
var live_1 = require("./live");
Object.defineProperty(exports, "makeLive", { enumerable: true, get: function () { return live_1.makeLive; } });
var tries_1 = require("./tries");
Object.defineProperty(exports, "tryAccess", { enumerable: true, get: function () { return tries_1.tryAccess; } });
var undo_1 = require("./undo");
Object.defineProperty(exports, "undo", { enumerable: true, get: function () { return undo_1.undo; } });
var facts_1 = require("./facts");
Object.defineProperty(exports, "Told", { enumerable: true, get: function () { return facts_1.Told; } });
//# sourceMappingURL=index.js.map