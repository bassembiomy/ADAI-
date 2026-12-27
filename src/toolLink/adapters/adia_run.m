% ADIA design link, adapter protocol 1 for MATLAB (R2019a or newer) and GNU Octave (7 or newer).
% Started with the environment variables ADIA_REQUEST and ADIA_RESPONSE. Request text is only used as data:
% names are checked against a fixed pattern and read with dynamic fields, never evaluated.
function adia_run()
  try
    request = jsondecode(read_text(getenv('ADIA_REQUEST')));
    response = handle(request);
  catch err
    response = struct('ok', false, 'code', 'TOOL_ERROR', 'message', err.message);
    if strncmp(err.identifier, 'adia:', 5)
      response.code = err.identifier(6:end);
    end
  end
  write_text(getenv('ADIA_RESPONSE'), jsonencode(response));
end

function fail(code, message)
  error(['adia:' code], '%s', message);
end

function octave = is_octave()
  octave = exist('OCTAVE_VERSION', 'builtin') > 0;
end

function text = read_text(file)
  if is_octave()
    fid = fopen(file, 'r');
  else
    fid = fopen(file, 'r', 'n', 'UTF-8');
  end
  if fid < 0, fail('TOOL_ERROR', ['Cannot read ' file]); end
  text = fread(fid, Inf, '*char')';
  fclose(fid);
end

function write_text(file, text)
  if is_octave()
    fid = fopen(file, 'w');
  else
    fid = fopen(file, 'w', 'n', 'UTF-8');
  end
  fwrite(fid, text, 'char');
  fclose(fid);
end

function items = as_cells(list)
  if isempty(list)
    items = {};
  elseif iscell(list)
    items = list(:)';
  else
    items = num2cell(list(:)');
  end
end

function response = handle(request)
  file = request.file;
  [~, ~, extension] = fileparts(file);
  extension = lower(extension);
  model = any(strcmp(extension, {'.slx', '.mdl'}));
  if ~model && ~strcmp(extension, '.m')
    fail('BAD_REQUEST', 'Only .m scripts and Simulink .slx/.mdl models are run');
  end
  if exist(file, 'file') ~= 2 && exist(file, 'file') ~= 4
    fail('FILE_MISSING', ['No such file: ' file]);
  end
  if ~any(strcmp(request.action, {'run', 'names'}))
    fail('BAD_REQUEST', 'This adapter does not write into files');
  end
  if ~isempty(request.configuration)
    fail('BAD_REQUEST', 'Configurations are not supported for MATLAB and Octave files');
  end
  inputs = as_cells(request.inputs);
  adia = struct();
  for i = 1:numel(inputs)
    parts = name_parts(inputs{i}.name, '^[A-Za-z]\w*(\.\w+)*$');
    adia = setfield(adia, parts{:}, double(inputs{i}.value));
  end
  before = folder_files(file);
  if model
    if is_octave(), fail('TOOL_ERROR', 'Simulink models need MATLAB with Simulink; Octave cannot run them'); end
    [data, times, files] = simulate(file, inputs, adia);
  else
    check_inputs_used(file, inputs);
    data = run_script(file, adia);
    if ~isempty(inputs) && ~(isfield(data, 'adia') && isequal(data.adia, adia))
      fail('TOOL_ERROR', 'The script removes or replaces the inputs ADIA gives it in the struct "adia" (for example with "clear" or "clear all"); remove that line');
    end
    if isfield(data, 'adia'), data = rmfield(data, 'adia'); end
    times = struct();
    files = script_files(file);
  end
  response = struct('ok', true);
  if strcmp(request.action, 'names')
    response.names = list_names(data, times);
    return
  end
  outputs = as_cells(request.outputs);
  values = cell(1, numel(outputs));
  problems = {};
  for i = 1:numel(outputs)
    [value, problem] = output_value(data, times, outputs{i}.name);
    if isempty(problem)
      values{i} = struct('name', outputs{i}.name, 'value', value, 'unit', '');
    else
      problems{end + 1} = [outputs{i}.name ': ' problem]; %#ok<AGROW>
    end
  end
  if ~isempty(problems)
    fail('NO_VALUE', ['No value for ' strjoin(problems, '; ')]);
  end
  % Files the run wrote are its results, not what it depends on.
  files = [{file}, unwritten(files, before, folder_files(file))];
  response.values = values;
  response.files = unique(files);
  response.changed = false;
  if is_octave()
    response.toolVersion = ['GNU Octave ' version()];
  else
    response.toolVersion = ['MATLAB ' version()];
  end
end

function parts = name_parts(name, pattern)
  if ~ischar(name) || isempty(regexp(name, pattern, 'once'))
    fail('BAD_REQUEST', ['Not a variable or field name: ' name]);
  end
  parts = strsplit(name, '.');
end

function check_inputs_used(file, inputs)
  text = read_text(file);
  for i = 1:numel(inputs)
    last = strsplit(inputs{i}.name, '.');
    if isempty(regexp(text, '\<adia\>', 'once')) || isempty(regexp(text, ['\<' last{end} '\>'], 'once'))
      fail('TOOL_ERROR', ['The script does not use the input adia.' inputs{i}.name ', so its result would not depend on the model']);
    end
  end
end

% The script runs in this function's workspace. It may "clear" it: only built-ins are used afterwards.
function adia_result__ = run_script(adia_script__, adia)
  [adia_folder__, adia_name__] = fileparts(adia_script__);
  if ~isvarname(adia_name__)
    error('adia:TOOL_ERROR', 'The file name "%s" is not a valid script name (letters, digits and _, starting with a letter)', adia_name__);
  end
  clear adia_folder__ adia_name__
  run(adia_script__);
  adia_names__ = who();
  adia_result__ = struct();
  for adia_index__ = 1:numel(adia_names__)
    adia_one__ = adia_names__{adia_index__};
    if isempty(regexp(adia_one__, '^adia_\w*__$', 'once')) && ~strcmp(adia_one__, 'adia_script__')
      adia_result__.(adia_one__) = eval(adia_one__); % a name that who() itself returned
    end
  end
end

function found = folder_files(file)
  folder = fileparts(file);
  entries = dir(folder);
  found = struct('path', {{}}, 'stamp', {{}});
  for i = 1:numel(entries)
    [~, ~, extension] = fileparts(entries(i).name);
    if ~entries(i).isdir && any(strcmpi(extension, {'.m', '.mat', '.slx', '.mdl', '.sldd', '.csv', '.xls', '.xlsx', '.txt', '.json', '.xml', '.dat'}))
      found.path{end + 1} = fullfile(folder, entries(i).name);
      found.stamp{end + 1} = stamp_of(found.path{end}, entries(i));
      if numel(found.path) >= 500, break; end
    end
  end
end

% The content where the file is small: a time stamp has whole seconds only.
function stamp = stamp_of(file, entry)
  stamp = sprintf('%d %.10f', entry.bytes, entry.datenum);
  if entry.bytes <= 5e6
    fid = fopen(file, 'r');
    if fid >= 0
      stamp = fread(fid, Inf, '*uint8');
      fclose(fid);
    end
  end
end

function kept = unwritten(files, before, after)
  kept = {};
  for i = 1:numel(files)
    a = find(strcmp(files{i}, after.path), 1);
    b = find(strcmp(files{i}, before.path), 1);
    if isempty(a) || (~isempty(b) && isequal(before.stamp{b}, after.stamp{a}))
      kept{end + 1} = files{i}; %#ok<AGROW>
    end
  end
end

function files = script_files(file)
  near = folder_files(file);
  files = near.path;
  if ~is_octave()
    try
      required = matlab.codetools.requiredFilesAndProducts(file);
      files = [files, required(:)'];
    catch
    end
  end
end

function [data, times, files] = simulate(file, inputs, adia)
  [folder, model] = fileparts(file);
  addpath(folder);
  cd(folder);
  load_system(file);
  cleanup = onCleanup(@() close_system(model, 0));
  in = Simulink.SimulationInput(model);
  uses_adia = ~isempty(Simulink.findVars(model, 'Name', 'adia'));
  for i = 1:numel(inputs)
    name = inputs{i}.name;
    used = [];
    if isvarname(name), used = Simulink.findVars(model, 'Name', name); end
    if ~isempty(used)
      if strcmp(used(1).SourceType, 'model workspace')
        in = in.setVariable(name, double(inputs{i}.value), 'Workspace', model);
      else
        in = in.setVariable(name, double(inputs{i}.value));
      end
    elseif ~uses_adia
      fail('TOOL_ERROR', ['The model does not use a variable "' name '", so its result would not depend on the model']);
    end
  end
  if uses_adia, in = in.setVariable('adia', adia); end
  out = sim(in);
  if isprop(out, 'ErrorMessage') && ~isempty(out.ErrorMessage)
    fail('TOOL_ERROR', out.ErrorMessage);
  end
  data = struct();
  times = struct();
  names = out.who();
  logs = get_param(model, 'SignalLoggingName');
  for i = 1:numel(names)
    item = out.get(names{i});
    if strcmp(names{i}, logs) && isa(item, 'Simulink.SimulationData.Dataset')
      for k = 1:item.numElements
        element = item.getElement(k);
        if isvarname(element.Name)
          [data.(element.Name), t] = series(element.Values);
          if ~isempty(t), times.(element.Name) = t; end
        end
      end
    else
      [data.(names{i}), t] = series(item);
      if ~isempty(t), times.(names{i}) = t; end
    end
  end
  files = folder_files(file);
  files = files.path;
  try
    required = dependencies.fileDependencyAnalysis(file);
    files = [files, required(:)'];
  catch
  end
end

function [value, time] = series(item)
  time = [];
  value = item;
  if isa(item, 'timeseries')
    value = item.Data(:, :);
    time = item.Time;
  end
end

function [value, problem] = output_value(data, times, name)
  value = 0;
  problem = '';
  token = regexp(name, '^(?:(final|max|min|mean|rms):)?([A-Za-z]\w*(?:\.\w+)*)$', 'tokens', 'once');
  if isempty(token)
    fail('BAD_REQUEST', ['Not an output name: ' name]);
  end
  if numel(token) == 1
    measure = '';
    path = token{1};
  else
    measure = token{1};
    path = token{2};
  end
  parts = strsplit(path, '.');
  item = data;
  for i = 1:numel(parts)
    if isstruct(item) && isscalar(item) && isfield(item, parts{i})
      item = item.(parts{i});
    elseif ~is_octave() && isobject(item) && isscalar(item) && isprop(item, parts{i})
      item = item.(parts{i});
    else
      problem = 'no such variable or field';
      return
    end
  end
  time = [];
  if isfield(times, parts{1}), time = times.(parts{1}); end
  if ~is_octave() && isa(item, 'timeseries')
    [item, time] = series(item);
  end
  if ~(isnumeric(item) || islogical(item)), problem = 'not a number'; return; end
  if isempty(item), problem = 'empty'; return; end
  item = double(full(item));
  if ~isreal(item), problem = 'a complex number'; return; end
  if ~all(isfinite(item(:))), problem = 'contains NaN or Inf'; return; end
  if isempty(measure)
    if ~isscalar(item), problem = 'more than one number; use final:, max:, min:, mean: or rms:'; return; end
    value = item;
    return
  end
  if strcmp(measure, 'final') && ~isvector(item), problem = 'final: needs a single signal'; return; end
  timed = numel(time) == numel(item) && numel(item) > 1 && time(end) > time(1);
  switch measure
    case 'final', value = item(end);
    case 'max', value = max(item(:));
    case 'min', value = min(item(:));
    case 'mean'
      % A logged signal is averaged over time: a variable-step solver does not sample evenly.
      if timed, value = trapz(time(:), item(:)) / (time(end) - time(1)); else, value = mean(item(:)); end
    case 'rms'
      if timed, value = sqrt(trapz(time(:), item(:) .^ 2) / (time(end) - time(1))); else, value = sqrt(mean(item(:) .^ 2)); end
  end
end

function names = list_names(data, times)
  names = {};
  fields = fieldnames(data);
  for i = 1:numel(fields)
    names = add_names(names, data.(fields{i}), fields{i}, isfield(times, fields{i}), 1);
  end
end

function names = add_names(names, item, path, timed, depth)
  if numel(names) >= 2000, return; end
  if isstruct(item) && isscalar(item) && depth < 4
    fields = fieldnames(item);
    for i = 1:numel(fields)
      names = add_names(names, item.(fields{i}), [path '.' fields{i}], timed, depth + 1);
    end
  elseif (isnumeric(item) || islogical(item)) && ~isempty(item) && isreal(item)
    item = double(full(item));
    if ~all(isfinite(item(:))), return; end
    if isscalar(item) && ~timed
      names{end + 1} = struct('name', path, 'label', path, 'value', item, 'unit', '', 'canSet', depth == 1);
    elseif isvector(item)
      names{end + 1} = struct('name', ['final:' path], 'label', ['final value of ' path], 'value', item(end), 'unit', '', 'canSet', false);
      names{end + 1} = struct('name', ['max:' path], 'label', ['maximum of ' path], 'value', max(item), 'unit', '', 'canSet', false);
    end
  end
end
