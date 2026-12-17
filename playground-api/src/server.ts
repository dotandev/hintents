// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import { createApp } from './app';
import { loadConfig } from './config';

const config = loadConfig();
const app = createApp(config);

app.listen(config.port, () => {
  console.log(
    `[playground-api] listening on ${config.port}; slots=${config.buildSlots} origins=${config.allowedOrigins.join(',')}`,
  );
});
