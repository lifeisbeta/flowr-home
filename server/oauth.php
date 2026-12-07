<?php
declare(strict_types=1);
/**
 * Public OAuth client IDs (tracked + deployed on purpose: these are public identifiers, not
 * secrets). An empty or YOUR_ placeholder keeps that provider dormant (503).
 * Google: Cloud project "Flowr", web client "Flowr Web".
 * Apple: the web aud is the SERVICES ID; a native shell's aud would be the bundle id.
 */
const GOOGLE_OAUTH_CLIENT_IDS = ['YOUR_GOOGLE_WEB_CLIENT_ID'];
const APPLE_OAUTH_CLIENT_IDS = ['YOUR_APPLE_SERVICES_ID'];
