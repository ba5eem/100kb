#!/usr/bin/env ruby
# frozen_string_literal: true

# Writes ios/AirGapQR.xcodeproj from the files in ios/AirGapQR and ios/AirGapQRUITests, without Xcode (Linux or macOS).
#
#   gem install xcodeproj -v 1.28.1
#   ruby tools/gen_xcodeproj.rb            # after adding, removing or renaming a file; commit the result
#   ruby tools/gen_xcodeproj.rb --check    # exit 1 unless the committed project is what would be written
#
# The project is in the Xcode 15.0 format (objectVersion 60: one file reference per file, groups that
# mirror the folders), which Xcode 15.0 and everything newer opens. The same files always give the same
# bytes, and nothing is written when the result is not a project Xcode could build.

require 'digest'
require 'fileutils'
require 'json'
require 'tmpdir'

begin
  gem 'xcodeproj', '1.28.1' # --check compares bytes, and another version may spell the same project differently
  require 'xcodeproj'
rescue LoadError => e
  abort "#{e.message}\nRun: gem install xcodeproj -v 1.28.1"
end

module AirGapQRProject
  NAME    = 'AirGapQR' # the target, its product, the scheme and the source folder
  TESTS   = "#{NAME}UITests" # the target of the tests that tap through the app, their product and their source folder
  IOS     = File.expand_path('../ios', __dir__)
  SOURCES = File.join(IOS, NAME)
  PROJECT = File.join(IOS, "#{NAME}.xcodeproj")
  SCHEME  = "xcshareddata/xcschemes/#{NAME}.xcscheme"
  OUTPUTS = ['project.pbxproj', 'project.xcworkspace/contents.xcworkspacedata', SCHEME].freeze

  # The local Swift packages, by their folder as seen from ios/, and the library that the app takes from each.
  PACKAGES = { 'AGQRKit' => 'AGQRKit', '../still' => 'Lux' }.freeze

  # What a file under ios/AirGapQR becomes, by extension: [build phase, Xcode's name for the file type].
  # A file with any other extension only gets a reference: Xcode lists it and does not build it.
  # Info.plist has to stay that way. INFOPLIST_FILE already hands it to the build, and copied as a resource
  # as well it stops the build with "Multiple commands produce Info.plist".
  KINDS = {
    '.swift'     => [:sources,   'sourcecode.swift'],
    '.xcassets'  => [:resources, 'folder.assetcatalog'],
    '.xcprivacy' => [:resources, 'text.xml'],
    '.xcstrings' => [:resources, 'text.json.xcstrings'],
    '.plist'     => [nil,        'text.plist.xml']
  }.freeze

  # Files the target settings below rely on, and the build phase each belongs to.
  REQUIRED = { 'Info.plist' => nil, 'Assets.xcassets' => :resources, 'PrivacyInfo.xcprivacy' => :resources }.freeze

  Obj = Xcodeproj::Project::Object

  # The gem derives an object's id from its whole subtree, so one added file would renumber the target and
  # nearly everything else. Deriving it from names alone leaves every other id, and the scheme, untouched.
  class StableIDs < Xcodeproj::Project::UUIDGenerator
    private

    def path_component_for_object(object)
      file = object.respond_to?(:file_ref) && object.file_ref
      "#{object.isa} #{file ? file.hierarchy_path : object.display_name}"
    end

    def uuid_for_path(path)
      Digest::SHA256.hexdigest(path)[0, 24].upcase # 24 hex digits, the length of Xcode's own ids
    end
  end

  module_function

  # Project level: the settings of Xcode 16's "iOS App" template.
  def project_settings(configuration)
    yes = %w[
      ASSETCATALOG_COMPILER_GENERATE_SWIFT_ASSET_SYMBOL_EXTENSIONS CLANG_ANALYZER_NONNULL CLANG_ENABLE_MODULES
      CLANG_ENABLE_OBJC_ARC CLANG_ENABLE_OBJC_WEAK CLANG_WARN_BLOCK_CAPTURE_AUTORELEASING CLANG_WARN_BOOL_CONVERSION
      CLANG_WARN_COMMA CLANG_WARN_CONSTANT_CONVERSION CLANG_WARN_DEPRECATED_OBJC_IMPLEMENTATIONS
      CLANG_WARN_DOCUMENTATION_COMMENTS CLANG_WARN_EMPTY_BODY CLANG_WARN_ENUM_CONVERSION
      CLANG_WARN_INFINITE_RECURSION CLANG_WARN_INT_CONVERSION CLANG_WARN_NON_LITERAL_NULL_CONVERSION
      CLANG_WARN_OBJC_IMPLICIT_RETAIN_SELF CLANG_WARN_OBJC_LITERAL_CONVERSION
      CLANG_WARN_QUOTED_INCLUDE_IN_FRAMEWORK_HEADER CLANG_WARN_RANGE_LOOP_ANALYSIS CLANG_WARN_STRICT_PROTOTYPES
      CLANG_WARN_SUSPICIOUS_MOVE CLANG_WARN_UNREACHABLE_CODE CLANG_WARN__DUPLICATE_METHOD_MATCH
      ENABLE_STRICT_OBJC_MSGSEND ENABLE_USER_SCRIPT_SANDBOXING GCC_NO_COMMON_BLOCKS
      GCC_WARN_64_TO_32_BIT_CONVERSION GCC_WARN_UNDECLARED_SELECTOR GCC_WARN_UNUSED_FUNCTION
      GCC_WARN_UNUSED_VARIABLE LOCALIZATION_PREFERS_STRING_CATALOGS MTL_FAST_MATH
    ]
    settings = yes.to_h { |name| [name, 'YES'] }.merge(
      'ALWAYS_SEARCH_USER_PATHS' => 'NO',
      'CLANG_ANALYZER_NUMBER_OBJECT_CONVERSION' => 'YES_AGGRESSIVE',
      'CLANG_CXX_LANGUAGE_STANDARD' => 'gnu++20',
      'CLANG_WARN_DIRECT_OBJC_ISA_USAGE' => 'YES_ERROR',
      'CLANG_WARN_OBJC_ROOT_CLASS' => 'YES_ERROR',
      'CLANG_WARN_UNGUARDED_AVAILABILITY' => 'YES_AGGRESSIVE',
      'COPY_PHASE_STRIP' => 'NO',
      'GCC_C_LANGUAGE_STANDARD' => 'gnu17',
      'GCC_WARN_ABOUT_RETURN_TYPE' => 'YES_ERROR',
      'GCC_WARN_UNINITIALIZED_AUTOS' => 'YES_AGGRESSIVE',
      'IPHONEOS_DEPLOYMENT_TARGET' => '17.0',
      'SDKROOT' => 'iphoneos'
    )
    if configuration == 'Debug'
      settings.merge!(
        'DEBUG_INFORMATION_FORMAT' => 'dwarf',
        'ENABLE_TESTABILITY' => 'YES',
        'GCC_DYNAMIC_NO_PIC' => 'NO',
        'GCC_OPTIMIZATION_LEVEL' => '0',
        'GCC_PREPROCESSOR_DEFINITIONS' => ['DEBUG=1', '$(inherited)'],
        'MTL_ENABLE_DEBUG_INFO' => 'INCLUDE_SOURCE',
        'ONLY_ACTIVE_ARCH' => 'YES',
        'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => 'DEBUG $(inherited)',
        'SWIFT_OPTIMIZATION_LEVEL' => '-Onone'
      )
    else
      settings.merge!(
        'DEBUG_INFORMATION_FORMAT' => 'dwarf-with-dsym',
        'ENABLE_NS_ASSERTIONS' => 'NO',
        'MTL_ENABLE_DEBUG_INFO' => 'NO',
        'SWIFT_COMPILATION_MODE' => 'wholemodule',
        'VALIDATE_PRODUCT' => 'YES'
      )
    end
    settings.sort.to_h
  end

  # Target level, the same in Debug and Release.
  #
  # Xcode generates the app's Info.plist from the INFOPLIST_KEY_ settings. Each Xcode knows a fixed list of
  # them and ignores any other name without a word, so only names that Xcode 15.0 already knew are used
  # here. The two keys without one are in ios/AirGapQR/Info.plist, which Xcode merges with the generated
  # keys: UIFileSharingEnabled has no such setting, and ITSAppUsesNonExemptEncryption got one in Xcode 26.
  def target_settings
    {
      'ASSETCATALOG_COMPILER_APPICON_NAME' => 'AppIcon',
      'ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME' => 'AccentColor',
      'CODE_SIGN_STYLE' => 'Automatic',
      'CURRENT_PROJECT_VERSION' => '1',
      'DEVELOPMENT_TEAM' => '', # none: whoever builds for a phone chooses their own team in Xcode
      'ENABLE_PREVIEWS' => 'YES',
      'GENERATE_INFOPLIST_FILE' => 'YES',
      'INFOPLIST_FILE' => "#{NAME}/Info.plist",
      'INFOPLIST_KEY_CFBundleDisplayName' => 'Lux',
      # With UIFileSharingEnabled, this is what makes the received files appear in the Files app.
      'INFOPLIST_KEY_LSSupportsOpeningDocumentsInPlace' => 'YES',
      'INFOPLIST_KEY_NSCameraUsageDescription' =>
        'Lux uses the camera to read the picture on the other screen that carries your file. Nothing leaves this iPhone.',
      'INFOPLIST_KEY_UIApplicationSceneManifest_Generation' => 'YES',
      'INFOPLIST_KEY_UIApplicationSupportsIndirectInputEvents' => 'YES',
      'INFOPLIST_KEY_UILaunchScreen_Generation' => 'YES',
      # Portrait only. Xcode's General tab edits the _iPhone setting; the plain one covers an iPad that
      # runs the app in iPhone compatibility mode, where the ~iphone key is not read.
      'INFOPLIST_KEY_UISupportedInterfaceOrientations' => 'UIInterfaceOrientationPortrait',
      'INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone' => 'UIInterfaceOrientationPortrait',
      'LD_RUNPATH_SEARCH_PATHS' => ['$(inherited)', '@executable_path/Frameworks'],
      'MARKETING_VERSION' => '1.0',
      'PRODUCT_BUNDLE_IDENTIFIER' => 'com.example.AirGapQR', # a placeholder: replace it with an identifier you own
      'PRODUCT_NAME' => '$(TARGET_NAME)',
      'SUPPORTED_PLATFORMS' => 'iphoneos iphonesimulator',
      'SUPPORTS_MACCATALYST' => 'NO',
      'SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD' => 'NO',
      'SUPPORTS_XR_DESIGNED_FOR_IPHONE_IPAD' => 'NO',
      'SWIFT_EMIT_LOC_STRINGS' => 'YES',
      'SWIFT_VERSION' => '5.0',
      'TARGETED_DEVICE_FAMILY' => '1' # iPhone
    }
  end

  # Target level of the tests, the same in Debug and Release: the settings of Xcode's template.
  def test_settings
    {
      'CODE_SIGN_STYLE' => 'Automatic',
      'CURRENT_PROJECT_VERSION' => '1',
      'DEVELOPMENT_TEAM' => '',
      'GENERATE_INFOPLIST_FILE' => 'YES',
      'MARKETING_VERSION' => '1.0',
      'PRODUCT_BUNDLE_IDENTIFIER' => "com.example.#{TESTS}",
      'PRODUCT_NAME' => '$(TARGET_NAME)',
      'SWIFT_EMIT_LOC_STRINGS' => 'NO',
      'SWIFT_VERSION' => '5.0',
      'TARGETED_DEVICE_FAMILY' => '1', # iPhone
      'TEST_TARGET_NAME' => NAME
    }
  end

  # Mirrors `folder` in `group` and puts each file in its build phase. Records what it adds in `files`,
  # as path below `root` => build phase.
  def add_folder(project, group, folder, phases, files, root = folder)
    Dir.children(folder).reject { |name| name.start_with?('.') }.sort.each do |name|
      path = File.join(folder, name)
      extension = File.extname(name)
      phase, type = KINDS[extension]
      if File.directory?(path) && type.nil?
        subgroup = project.new(Obj::PBXGroup)
        subgroup.path = name
        add_folder(project, subgroup, path, phases, files, root)
        group.children << subgroup unless subgroup.children.empty? # git keeps no empty folders either
        next
      end
      file = project.new(Obj::PBXFileReference)
      file.path = name
      file.source_tree = '<group>'
      file.include_in_index = nil # Xcode writes it for products only
      file.last_known_file_type = type || Xcodeproj::Constants::FILE_TYPES_BY_EXTENSION[extension.delete('.')]
      group.children << file
      phases[phase].add_file_reference(file) if phase
      files[path.delete_prefix("#{root}/")] = phase
    end
  end

  # A target with the three build phases every Xcode template has. Built by hand so it holds what the template holds and nothing else.
  def add_target(project, name, type, settings)
    target = project.new(Obj::PBXNativeTarget)
    project.targets << target
    target.name = name
    target.product_name = name
    target.product_type = Xcodeproj::Constants::PRODUCT_TYPE_UTI[type]
    target.product_reference = project.products_group.new_product_ref_for_target(name, type)
    target.build_configuration_list = project.new(Obj::XCConfigurationList)
    target.build_configuration_list.default_configuration_is_visible = '0'
    target.build_configuration_list.default_configuration_name = 'Release'
    %w[Debug Release].each do |configuration_name|
      configuration = project.new(Obj::XCBuildConfiguration)
      configuration.name = configuration_name
      configuration.build_settings = settings
      target.build_configuration_list.build_configurations << configuration
    end
    phases = { sources: Obj::PBXSourcesBuildPhase, frameworks: Obj::PBXFrameworksBuildPhase,
               resources: Obj::PBXResourcesBuildPhase }.transform_values { |kind| project.new(kind) }
    phases.each_value { |phase| target.build_phases << phase }
    [target, phases]
  end

  # Adds the group that mirrors ios/NAME at `position` and returns its files.
  def add_sources(project, name, position, phases)
    group = project.new(Obj::PBXGroup)
    group.path = name
    project.main_group.children.insert(position, group)
    files = {}
    add_folder(project, group, File.join(IOS, name), phases, files)
    files
  end

  def build(project_path)
    project = Xcodeproj::Project.new(project_path, false, 60)
    root = project.root_object
    main = project.main_group
    main.children.find { |child| child.display_name == 'Frameworks' }.remove_from_project # the gem adds it, Xcode does not
    root.build_configuration_list.build_configurations.each do |configuration|
      configuration.build_settings = project_settings(configuration.name)
    end

    target, phases = add_target(project, NAME, :application, target_settings)
    files = { NAME => add_sources(project, NAME, 0, phases) }

    # The local packages, as Xcode 15 records "Add Package Dependencies > Add Local": relative to ios/.
    PACKAGES.each do |folder, library|
      package = project.new(Obj::XCLocalSwiftPackageReference)
      package.relative_path = folder
      root.package_references << package
      product = project.new(Obj::XCSwiftPackageProductDependency)
      product.product_name = library
      product.package = package
      target.package_product_dependencies << product
      link = project.new(Obj::PBXBuildFile)
      link.product_ref = product
      phases[:frameworks].files << link
    end

    tests, phases = add_target(project, TESTS, :ui_test_bundle, test_settings)
    files[TESTS] = add_sources(project, TESTS, 1, phases)
    tests.add_dependency(target)

    root.development_region = 'en'
    root.known_regions = %w[en Base]
    root.minimized_project_reference_proxies = nil # these two belong to newer formats than objectVersion 60
    root.preferred_project_object_version = nil
    root.attributes = {
      'BuildIndependentTargetsInParallel' => '1',
      'LastSwiftUpdateCheck' => '1600',
      'LastUpgradeCheck' => '1600',
      'TargetAttributes' => {
        target.uuid => { 'CreatedOnToolsVersion' => '16.0' },
        tests.uuid => { 'CreatedOnToolsVersion' => '16.0', 'TestTargetID' => target.uuid }
      }
    }

    count = project.objects.size
    StableIDs.new([project]).generate! # also renames the ids in TargetAttributes and in the dependency
    raise 'two objects were given the same id' unless project.objects.size == count

    [project, target, tests, files]
  end

  # Writes the three files of the project into `project_path` and returns the files it found, by target.
  def write(project_path)
    project, target, tests, files = build(project_path)
    project.save
    scheme = Xcodeproj::XCScheme.new
    scheme.add_build_target(target)
    scheme.add_test_target(tests) # built for testing only
    scheme.set_launch_target(target)
    # Otherwise Xcode films every UI test, and on a Mac with few processors that takes one of them.
    scheme.test_action.xml_element.attributes['preferredScreenCaptureFormat'] = 'screenshots'
    scheme.save_as(project_path, NAME, true)
    FileUtils.mkdir_p(File.join(project_path, 'project.xcworkspace'))
    File.write(File.join(project_path, OUTPUTS[1]), <<~XML)
      <?xml version="1.0" encoding="UTF-8"?>
      <Workspace
         version = "1.0">
         <FileRef
            location = "self:">
         </FileRef>
      </Workspace>
    XML
    files
  end

  # What is wrong with the files of one target: its build phases have to hold exactly the files found on disk.
  def problems_with_files(target, files)
    built = { sources: target.source_build_phase, resources: target.resources_build_phase }.flat_map do |phase, object|
      object.files.map { |file| [file.file_ref.full_path.to_s, phase] }
    end
    expected = files.reject { |_, phase| phase.nil? }.map { |path, phase| ["#{target.name}/#{path}", phase] }
    names = expected.map { |path, _| File.basename(path) }
    twice = names.select { |name| names.count(name) > 1 }.uniq
    problems = []
    problems << "the build phases of #{target.name} hold #{built.sort} instead of #{expected.sort}" unless built.sort == expected.sort
    problems << "there is no Swift file under ios/#{target.name}" unless files.value?(:sources)
    problems << "#{twice.join(', ')}: two files in one target cannot share a name" unless twice.empty?
    problems
  end

  # What is wrong with the target of the tests. Xcode runs UI tests on the app that the settings, the attributes and the dependency name.
  def problems_with_tests(project, target, tests)
    problems = []
    problems << 'the UI tests are not of the kind that taps' unless tests.product_type == Xcodeproj::Constants::PRODUCT_TYPE_UTI[:ui_test_bundle]
    problems << 'the UI tests do not depend on the app' unless
      tests.dependencies.map(&:target) == [target] && tests.dependencies.map { |one| one.target_proxy.remote_global_id_string } == [target.uuid] &&
      tests.dependencies.map { |one| one.target_proxy.container_portal } == [project.root_object.uuid]
    problems << 'the UI tests name another app in TargetAttributes' unless
      project.root_object.attributes['TargetAttributes'].dig(tests.uuid, 'TestTargetID') == target.uuid
    problems << 'the UI tests link a package' unless tests.package_product_dependencies.empty? && tests.frameworks_build_phase.files.empty?
    problems
  end

  # Reads the written project back and stops unless it is one Xcode can open and build: every object is
  # reachable and every file or group sits in exactly one group (Xcode refuses a project that breaks
  # this), the build phases hold exactly the files found on disk, the settings and the packages came
  # through, the scheme points at the targets, and the files the settings name are there and readable.
  def verify!(project_path, files)
    problems = []
    project = Xcodeproj::Project.open(project_path)
    target, tests, *others = project.targets
    problems << "the targets are #{project.targets.map(&:name).join(', ')}" unless [target.name, tests.name] == [NAME, TESTS] && others.empty?

    grouped = project.objects.grep(Obj::PBXGroup).flat_map { |group| group.children.map(&:uuid) }
    project.objects.each do |object|
      problems << "#{object.isa} #{object.display_name} is referenced by nothing" if object.referrers.empty?
      next unless [Obj::PBXGroup, Obj::PBXFileReference].include?(object.class) && !object.equal?(project.main_group)

      count = grouped.count(object.uuid)
      problems << "#{object.display_name} is in #{count} groups instead of one" unless count == 1
    end

    [target, tests].each { |one| problems.concat(problems_with_files(one, files[one.name])) }
    problems.concat(problems_with_tests(project, target, tests))

    REQUIRED.each do |name, phase|
      problems << "ios/#{NAME}/#{name} is missing or in the wrong build phase" unless files[NAME].key?(name) && files[NAME][name] == phase
      next unless File.file?(File.join(SOURCES, name))

      begin
        Xcodeproj::Plist.read_from_path(File.join(SOURCES, name)).is_a?(Hash) or raise 'not a dictionary'
      rescue StandardError => e
        problems << "ios/#{NAME}/#{name} is not a property list the build can read: #{e.message}"
      end
    end

    # The asset compiler stops the build when the icon set the settings name, or an image in it, is missing.
    { 'AppIcon.appiconset' => 'images', 'AccentColor.colorset' => 'colors' }.each do |set, key|
      folder = File.join(SOURCES, 'Assets.xcassets', set)
      begin
        named = JSON.parse(File.read(File.join(folder, 'Contents.json'), encoding: 'UTF-8')).fetch(key).map { |entry| entry['filename'] }
        missing = named.compact.reject { |file| File.file?(File.join(folder, file)) }
        problems << "Assets.xcassets/#{set} names #{missing.join(', ')}, which is not there" unless missing.empty?
        problems << "Assets.xcassets/#{set} has no image" if key == 'images' && named.compact.empty?
      rescue StandardError => e
        problems << "Assets.xcassets/#{set}/Contents.json: #{e.message}"
      end
    end

    linked = target.frameworks_build_phase.files.map do |file|
      file.product_ref && [file.product_ref.package.relative_path, file.product_ref.product_name]
    end
    problems << "the target links #{linked} instead of #{PACKAGES.to_a}" unless
      linked == PACKAGES.to_a && target.package_product_dependencies.map(&:product_name) == PACKAGES.values &&
      project.root_object.package_references.map(&:relative_path) == PACKAGES.keys
    PACKAGES.each do |folder, library|
      manifest = File.join(IOS, folder, 'Package.swift')
      problems << "#{manifest} has no library called #{library}" unless
        File.file?(manifest) && File.binread(manifest) =~ /\.library\(\s*name:\s*"#{library}"/
    end

    project.build_configurations.each do |configuration|
      problems << "project settings (#{configuration.name}) changed on the way" unless
        configuration.build_settings == project_settings(configuration.name)
    end
    { target => target_settings, tests => test_settings }.each do |one, settings|
      one.build_configurations.each do |configuration|
        problems << "settings of #{one.name} (#{configuration.name}) changed on the way" unless configuration.build_settings == settings
      end
    end

    scheme = Xcodeproj::XCScheme.new(File.join(project_path, SCHEME))
    launched = [scheme.launch_action, scheme.profile_action].map { |action| action.buildable_product_runnable.buildable_reference.target_uuid }
    problems << 'the scheme does not build and start the app alone' unless
      scheme.build_action.entries.flat_map { |entry| entry.buildable_references.map(&:target_uuid) } == [target.uuid] && launched.uniq == [target.uuid]
    problems << 'the scheme does not test with the UI tests' unless
      scheme.test_action.testables.reject(&:skipped?).flat_map { |one| one.buildable_references.map(&:target_uuid) } == [tests.uuid]

    pbxproj = File.join(project_path, OUTPUTS[0])
    written = File.binread(pbxproj)
    project.save
    problems << 'the project file changes when it is read and written again' unless File.binread(pbxproj) == written

    abort "NOT WRITTEN, the project would be invalid:\n  #{problems.join("\n  ")}" unless problems.empty?
  end

  def main(arguments)
    check = arguments == ['--check']
    abort 'usage: ruby tools/gen_xcodeproj.rb [--check]' unless check || arguments.empty?

    Dir.mktmpdir do |scratch|
      fresh = File.join(scratch, File.basename(PROJECT)) # the ids depend on this name, not on the folder
      files = write(fresh)
      verify!(fresh, files)

      entry_points = files[NAME].keys.count { |path| path.end_with?('.swift') && File.binread(File.join(SOURCES, path)) =~ /^\s*@main\b/ }
      warn "warning: #{entry_points} Swift files start a line with @main; an app has exactly one" unless entry_points == 1

      stale = OUTPUTS.reject do |file|
        File.file?(File.join(PROJECT, file)) && FileUtils.identical?(File.join(PROJECT, file), File.join(fresh, file))
      end
      abort "ios/#{NAME}.xcodeproj is out of date (#{stale.join(', ')}). Run: ruby tools/gen_xcodeproj.rb" if check && !stale.empty?

      stale.each do |file|
        FileUtils.mkdir_p(File.dirname(File.join(PROJECT, file)))
        FileUtils.cp(File.join(fresh, file), File.join(PROJECT, file))
      end
      counts = files[NAME].values.group_by(&:itself).transform_values(&:size)
      puts "ios/#{NAME}.xcodeproj #{check ? 'is up to date' : (stale.empty? ? 'unchanged' : 'written')}: " \
           "#{counts[:sources]} Swift files, #{counts[:resources]} resources, " \
           "not built: #{files[NAME].select { |_, phase| phase.nil? }.keys.join(', ')}; Swift files of UI tests: #{files[TESTS].size}"
    end
  end
end

AirGapQRProject.main(ARGV) if $PROGRAM_NAME == __FILE__
