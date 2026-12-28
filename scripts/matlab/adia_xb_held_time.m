function adia_xb_held_time()
% Which time does a source block see inside a Simulink based state that is left and entered again?
%
% Needs MATLAB, Simulink and Stateflow. No other file is needed. It takes about a minute.
% Run it, then send adia_xb_held_time.txt (or copy the text of the Command Window).
%
% The chart: Run is active for 3 ticks of 10 ms, Rest for 2 ticks, again and again. Run is the first state. Inside Run is one of
% these blocks, each in a chart of its own:
%   Step       from 1 to 3 at 0.055 s
%   Clock      the time a continuous source sees
%   Digital    a Digital Clock with the sample time of the state
%   Sine       sin(2 pi t), t = the time of the Sine Wave block
%   Count      a Discrete-Time Integrator of 100: how many steps the diagram made
% ADIA has two settings for "Block states on entry": Reset (time from the entry) and Held (time from the last exit).
% The third possibility is the time of the whole simulation. The table says which of the three each block follows.
    folder = tempname;
    mkdir(folder);
    text = sprintf('ADIA: time inside a Simulink based state, MATLAB %s\n', version);
    items = {
        'Step', 'simulink/Sources/Step', {'Time', '0.055', 'Before', '1', 'After', '3', 'SampleTime', '-1'}, @(t) 1 + 2 * (t >= 0.055)
        'Clock', 'simulink/Sources/Clock', {}, @(t) t
        'Digital', 'simulink/Sources/Digital Clock', {'SampleTime', '-1'}, @(t) t
        'Sine', 'simulink/Sources/Sine Wave', {'Frequency', '2*pi', 'SampleTime', '-1'}, @(t) sin(2 * pi * t)
        'Count', 'simulink/Discrete/Discrete-Time Integrator', {'SampleTime', '-1'}, @(t) 100 * t
        };
    for k = 1:size(items, 1)
        text = [text run_chart(folder, items(k, :))]; %#ok<AGROW>
    end
    try
        rmdir(folder, 's');
    catch
    end
    fprintf('%s=====\n', text);
    target = fullfile(pwd, 'adia_xb_held_time.txt');
    fid = fopen(target, 'w');
    if fid > 0
        fprintf(fid, '%s', text);
        fclose(fid);
        fprintf('Written to %s\n', target);
    end
end

function text = run_chart(folder, item)
    [name, library, params, law] = item{:};
    mdl = ['adia_xb_held_' name];
    try
        if isempty(ver('stateflow'))
            error('Stateflow is not installed.');
        end
        new_model(mdl, 24);
        load_system('sflib');
        add_block('sflib/Chart', [mdl '/Chart']);
        root = sfroot;
        ch = root.find('-isa', 'Stateflow.Chart', 'Path', [mdl '/Chart']);
        ch.ActionLanguage = 'C';
        ch.ChartUpdate = 'DISCRETE';
        ch.SampleTime = '0.01';
        outputs = {'y', 'active'};
        for k = 1:numel(outputs)
            d = Stateflow.Data(ch);
            d.Name = outputs{k};
            d.Scope = 'Output';
            d.DataType = 'double';
        end
        rest = Stateflow.State(ch);
        rest.Position = [50 80 200 100];
        rest.LabelString = sprintf('Rest\nentry: active = 0;');
        state = Stateflow.SimulinkBasedState(ch);
        state.Name = 'Run';
        state.Position = [400 80 200 100];
        inside = [mdl '/Chart/Run'];
        old = find_system(inside, 'SearchDepth', 1, 'LookUnderMasks', 'all', 'FollowLinks', 'on', 'BlockType', 'Outport');
        for k = 1:numel(old)
            delete_block(old{k});
        end
        add_block(library, [inside '/Source'], params{:});
        if strcmp(name, 'Count')
            add_block('simulink/Sources/Constant', [inside '/Hundred'], 'Value', '100');
            add_line(inside, 'Hundred/1', 'Source/1');
        end
        add_block('simulink/Sinks/Out1', [inside '/y']);
        add_line(inside, 'Source/1', 'y/1');
        labels = {'{active = 1;}', '[after(3, tick)]', '[after(2, tick)]{active = 1;}'};
        ends = {[], state; state, rest; rest, state};
        for k = 1:3
            t = Stateflow.Transition(ch);
            if ~isempty(ends{k, 1})
                t.Source = ends{k, 1};
            end
            t.Destination = ends{k, 2};
            if k == 1
                t.DestinationOClock = 0;
                t.SourceEndPoint = [500, 40];
            elseif k == 2
                t.SourceOClock = 6;
                t.DestinationOClock = 6;
                t.MidPoint = [325 260];
            else
                t.SourceOClock = 3;
                t.DestinationOClock = 9;
            end
            t.LabelString = labels{k};
        end
        for k = 1:numel(outputs)
            sink(mdl, outputs{k}, sprintf('Chart/%d', k), 40 * k);
        end
        save_system(mdl, fullfile(folder, [mdl '.slx']));
        simout = sim(mdl, 'ReturnWorkspaceOutputs', 'on');
        text = [name ': ' classify(double(simout.get('o_active')), double(simout.get('o_y')), law)];
    catch err
        text = sprintf('%s: not run: %s\n', name, full_message(err));
    end
    close_model(mdl);
end

% Compares the output in the active ticks with the law of the block at each of the three times.
function text = classify(active, got, law)
    active = active(:)' > 0.5;
    got = got(:)';
    entry = zeros(size(active));
    held = zeros(size(active));
    steps = 0;
    since = 0;
    for k = 1:numel(active)
        if active(k)
            if k == 1 || ~active(k - 1)
                since = 0;
            end
            entry(k) = 0.01 * since;
            held(k) = 0.01 * steps;
            since = since + 1;
            steps = steps + 1;
        end
    end
    times = {entry, held, 0.01 * (0:numel(active) - 1)};
    meaning = {'the entry (Reset)', 'the last exit (Held)', 'the whole simulation'};
    found = '';
    for m = 1:3
        if max(abs(got(active) - law(times{m}(active)))) < 1e-9
            found = [found ' / ' meaning{m}]; %#ok<AGROW>
        end
    end
    if isempty(found)
        found = ' / none of the three';
    end
    text = sprintf('time from%s\n  active  %s\n  output  %s\n', found(3:end), mat2str(double(active)), mat2str(got, 6));
end

function new_model(mdl, n)
    close_model(mdl);
    new_system(mdl);
    set_param(mdl, 'SolverType', 'Fixed-step', 'Solver', 'ode1', 'FixedStep', '0.01', 'StopTime', num2str((n - 1) * 0.01, 17));
end

function close_model(mdl)
    if bdIsLoaded(mdl)
        try
            close_system(mdl, 0);
        catch
        end
    end
end

function sink(mdl, name, from, y)
    block = ['Out_' name];
    add_block('simulink/Sinks/To Workspace', [mdl '/' block], 'VariableName', ['o_' name], 'SaveFormat', 'Array', 'MaxDataPoints', 'inf', ...
        'SampleTime', '0.01', 'Position', [560 y 680 y + 24]);
    add_line(mdl, from, [block '/1'], 'autorouting', 'on');
end

function text = full_message(err)
    text = err.message;
    for k = 1:min(numel(err.cause), 10)
        text = [text ' | ' full_message(err.cause{k})]; %#ok<AGROW>
    end
    if ~isempty(err.stack)
        text = sprintf('%s (%s, line %d)', text, err.stack(1).name, err.stack(1).line);
    end
    text = regexprep(regexprep(text, '<[^>]*>', ''), '\s+', ' ');
    text = text(1:min(end, 1500));
end
