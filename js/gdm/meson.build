minified_authd_proto_js =   custom_target('authd-min-proto',
  input: files('authdProtocol.js'),
  output: '@BASENAME@.min.js',
  command: [
    find_program('terser', required: true),
    '--compress',
    '--mangle',
    '--',
    '@INPUT@',
  ],
  capture: true,
)
