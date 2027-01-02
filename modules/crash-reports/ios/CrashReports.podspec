Pod::Spec.new do |s|
  s.name           = 'CrashReports'
  s.version        = '1.0.0'
  s.summary        = 'The crashes of this app, as iOS tells of them'
  s.description    = s.summary
  s.license        = 'MIT'
  s.author         = 'Jiten'
  s.homepage       = 'https://github.com/TraderSamwise/jiten'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: 'https://github.com/TraderSamwise/jiten.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'MetricKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.{h,m,swift}'
end
