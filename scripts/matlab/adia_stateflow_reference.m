function adia_stateflow_reference()
%ADIA_STATEFLOW_REFERENCE  Runs small reference charts in real Stateflow.
%   Builds each chart in a temporary model, simulates it with a 10 ms step and
%   writes what Stateflow computed, next to what ADIA expects.
%   Result files: adia_stateflow_results.txt and adia_stateflow_results.json
%   Column k+1 is the value after tick k; column 1 is the entry of the chart.

    out = struct();
    out.release = version;
    out.stateflow = license('test', 'Stateflow') && ~isempty(ver('stateflow'));
    out.simulink = license('test', 'Simulink') && ~isempty(ver('simulink'));
    out.fixedpoint = license('test', 'Fixed_Point_Toolbox') && ~isempty(ver('fixedpoint'));
    out.cases = {};
    fprintf('MATLAB %s | Simulink %d | Stateflow %d | Fixed-Point Designer %d\n', ...
        out.release, out.simulink, out.stateflow, out.fixedpoint);
    if ~out.stateflow || ~out.simulink
        fprintf('\nStateflow or Simulink is NOT available here, so no chart can run.\n');
        fprintf('Start the 30-day trial with Simulink and Stateflow, then run this file again.\n');
        save_results(out);
        return
    end

    cases = all_cases();
    for k = 1:numel(cases)
        result = run_case(cases{k}, k);
        out.cases{end + 1} = result;
        fprintf('%-34s %s\n', result.name, result.status);
        if ~isempty(result.message)
            fprintf('      %s\n', result.message);
        end
        if ~strcmp(result.status, 'SAME') && isempty(result.message)
            print_values(1, result);
        end
        if ~isempty(result.note)
            fprintf('      note: %s\n', result.note);
        end
        if k == 2 && ~isempty(result.message) && strcmp(result.message, out.cases{1}.message)
            fprintf('\nThe first charts fail for the same reason, so the rest is skipped.\n');
            break
        end
    end
    save_results(out);
    status = cellfun(@(c) c.status, out.cases, 'UniformOutput', false);
    fprintf('\n%d charts: %d same, %d different, %d for information, %d not run\n', numel(status), ...
        sum(strcmp(status, 'SAME')), sum(strcmp(status, 'DIFFERENT')), ...
        sum(strcmp(status, 'INFO')), sum(strcmp(status, 'NOT RUN')));
    fprintf('Please copy everything above this line, or send the file adia_stateflow_results.txt\n');
end

% ------------------------------------------------------------------ cases
function c = make_case(name, states, junctions, transitions, data, x, expected)
    % states:      {name, parent, actions, decomposition of its children}
    % junctions:   {name, parent, type}
    % transitions: {source ('' = default), destination, label, order, inner}
    % data:        {name, type, initial value}   (all are chart outputs)
    % expected:    {data name, values}; an empty list means "for information"
    c = struct('name', name, 'steps', 0);
    c.states = states;
    c.junctions = junctions;
    c.transitions = transitions;
    c.data = data;
    c.x = x;
    c.expected = expected;
end

function cases = all_cases()
    i32 = @(n) {n, 'int32', '0'};
    AB = {'A', '', '', 'OR'; 'B', '', 'entry: q = 1;', 'OR'};
    toA = {'', 'A', '', 1, false};
    cases = {};

    % --- temporal operators
    cases{end + 1} = make_case('before_early', AB, {}, ...
        [toA; {'A', 'B', '[before(3,tick) && x == 1]', 1, false}], i32('q'), [0 0 1 1], {'q', [0 0 1 1]});
    cases{end + 1} = make_case('before_late', AB, {}, ...
        [toA; {'A', 'B', '[before(3,tick) && x == 1]', 1, false}], i32('q'), [0 0 0 1 1], {'q', [0 0 0 0 0]});
    cases{end + 1} = make_case('after_ticks', AB, {}, ...
        [toA; {'A', 'B', 'after(3,tick)', 1, false}], i32('q'), zeros(1, 5), {'q', [0 0 0 1 1]});
    cases{end + 1} = make_case('after_msec', AB, {}, ...
        [toA; {'A', 'B', 'after(20,msec)', 1, false}], i32('q'), zeros(1, 4), {'q', [0 0 1 1]});
    cases{end + 1} = make_case('after_sec', AB, {}, ...
        [toA; {'A', 'B', 'after(0.02,sec)', 1, false}], i32('q'), zeros(1, 4), {'q', [0 0 1 1]});
    cases{end + 1} = make_case('every_period', {'A', '', 'on every(3,tick): n = n + 1;', 'OR'}, {}, toA, ...
        i32('n'), zeros(1, 8), {'n', [0 0 0 1 1 1 2 2]});
    cases{end + 1} = make_case('every_restarts_on_entry', {'A', '', 'on every(3,tick): n = n + 1;', 'OR'}, {}, ...
        [toA; {'A', 'A', '[x == 1]', 1, false}], i32('n'), [0 0 1 0 0 0 0], {'n', [0 0 0 0 0 1 1]});
    % the same restart seen by different operators and through another state
    cases{end + 1} = make_case('every_restart_long', {'A', '', sprintf(['entry: k = k + 1;\nduring: c = temporalCount(tick);\n' ...
        'on every(3,tick): n = n + 1;']), 'OR'}, {}, [toA; {'A', 'A', '[x == 1]', 1, false}], [i32('n'); i32('k'); i32('c')], ...
        [0 0 1 0 0 0 0 0 0 0 0 0], {'k', [1 1 2 2 2 2 2 2 2 2 2 2]; 'c', [0 1 1 1 2 3 4 5 6 7 8 9]; 'n', [0 0 0 0 0 1 1 1 2 2 2 3]});
    cases{end + 1} = make_case('every_restart_other_state', {'A', '', 'on every(3,tick): n = n + 1;', 'OR'; 'B', '', '', 'OR'}, {}, ...
        [toA; {'A', 'B', '[x == 1]', 1, false}; {'B', 'A', '', 1, false}], i32('n'), [0 0 1 0 0 0 0 0 0 0], {'n', [0 0 0 0 0 0 1 1 1 2]});
    cases{end + 1} = make_case('every_flow_restart', {'P', '', '', 'OR'; 'A', 'P', '', 'OR'}, {'j', 'P', 'CONNECTIVE'}, ...
        {'', 'P', '', 1, false; '', 'A', '', 1, false; 'P', 'P', '[x == 1]', 1, false; 'P', 'j', 'every(3,tick){n = n + 1;}', 2, true}, ...
        i32('n'), [0 0 1 0 0 0 0 0 0], {'n', [0 0 0 0 0 1 1 1 2]});
    cases{end + 1} = make_case('on_after_restart', {'A', '', 'on after(3,tick): n = n + 1;', 'OR'}, {}, ...
        [toA; {'A', 'A', '[x == 1]', 1, false}], i32('n'), [0 0 1 0 0 0 0 0], {'n', [0 0 0 0 0 1 2 3]});
    cases{end + 1} = make_case('every_as_trigger', AB, {}, ...
        [toA; {'A', 'B', 'every(2,tick)', 1, false}], i32('q'), zeros(1, 4), {'q', [0 0 1 1]});
    cases{end + 1} = make_case('temporal_count', ...
        {'A', '', sprintf('entry: e = temporalCount(tick);\nduring: n = temporalCount(tick);'), 'OR'}, {}, toA, ...
        [{'e', 'int32', '7'}; i32('n')], zeros(1, 4), {'e', [0 0 0 0]; 'n', [0 1 2 3]});
    cases{end + 1} = make_case('temporal_count_msec', {'A', '', 'during: n = temporalCount(msec);', 'OR'}, {}, toA, ...
        i32('n'), zeros(1, 4), {'n', [0 10 20 30]});
    cases{end + 1} = make_case('elapsed_sec', {'A', '', 'during: es = elapsed(sec);', 'OR'}, {}, toA, ...
        {'es', 'double', '0'}, zeros(1, 4), {'es', [0 0.01 0.02 0.03]});
    cases{end + 1} = make_case('time_after_a_junction', AB, {'j', '', 'CONNECTIVE'}, ...
        [toA; {'A', 'j', '', 1, false}; {'j', 'B', '[temporalCount(tick) == 2]', 1, false}], i32('q'), zeros(1, 4), {'q', [0 0 1 1]});

    % --- in(), change detection
    par = {'P', '', '', 'AND'; 'A', 'P', '', 'OR'; 'B', 'P', '', 'OR'; ...
        'A1', 'A', 'entry: a = 1;', 'OR'; 'A2', 'A', 'entry: a = 2;', 'OR'; ...
        'B1', 'B', 'entry: b = 1;', 'OR'; 'B2', 'B', 'entry: b = 2;', 'OR'};
    parT = {'', 'P', '', 1, false; '', 'A1', '', 1, false; '', 'B1', '', 1, false; 'A1', 'A2', '[x == 1]', 1, false};
    cases{end + 1} = make_case('in_state_same_tick', par, {}, [parT; {'B1', 'B2', '[in(A.A2)]', 1, false}], ...
        [i32('a'); i32('b')], [0 0 1 1], {'a', [1 1 2 2]; 'b', [1 1 2 2]});
    cases{end + 1} = make_case('has_changed_input', {'A', '', sprintf(['during: c = hasChanged(x);\n' ...
        'f = hasChangedFrom(x,1);\ng = hasChangedTo(x,2);']), 'OR'}, {}, toA, [i32('c'); i32('f'); i32('g')], ...
        [0 0 1 1 2 2 0], {'c', [0 0 1 0 1 0 1]; 'f', [0 0 0 0 1 0 0]; 'g', [0 0 0 0 1 0 0]});
    cases{end + 1} = make_case('has_changed_own_data', {'A', '', sprintf('during: y = y + 1;\nc = hasChanged(y);'), 'OR'}, ...
        {}, toA, [i32('y'); i32('c')], zeros(1, 4), {'y', [0 1 2 3]; 'c', [0 0 1 1]});

    % --- condition actions
    cases{end + 1} = make_case('action_order', ...
        {'A', '', 'exit: o = o*10 + 2;', 'OR'; 'B', '', 'entry: o = o*10 + 4;', 'OR'}, {}, ...
        [toA; {'A', 'B', '[x == 1]{o = o*10 + 1;}/o = o*10 + 3;', 1, false}], i32('o'), [0 0 1], {'o', [0 0 1234]});
    abc = [AB; {'C', '', 'entry: q = 2;', 'OR'}];
    cases{end + 1} = make_case('failed_path_keeps_effect', abc, {'j', '', 'CONNECTIVE'}, ...
        [toA; {'A', 'j', '[x == 1]{c = c + 1;}/d = 99;', 1, false}; {'j', 'B', '[x == 9]', 1, false}; ...
        {'A', 'C', '[c == 1]', 2, false}], [i32('q'); i32('c'); i32('d')], [0 1], {'q', [0 2]; 'c', [0 1]; 'd', [0 0]});
    cases{end + 1} = make_case('backtracking', abc, {'j', '', 'CONNECTIVE'; 'k', '', 'CONNECTIVE'}, ...
        [toA; {'A', 'j', '{u = u*10 + 1;}/ta = ta*10 + 1;', 1, false}; {'j', 'k', '{u = u*10 + 2;}/ta = ta*10 + 2;', 1, false}; ...
        {'k', 'B', '[x == 9]', 1, false}; {'j', 'C', '{u = u*10 + 3;}/ta = ta*10 + 3;', 2, false}], ...
        [i32('q'); i32('u'); i32('ta')], [0 0], {'q', [0 2]; 'u', [0 123]; 'ta', [0 13]});
    cases{end + 1} = make_case('terminal_junction', ...
        {'A', '', 'during: n = n + 1;', 'OR'; 'B', '', 'entry: q = 1;', 'OR'}, {'j', '', 'CONNECTIVE'}, ...
        [toA; {'A', 'j', '{c = c + 1;}', 1, false}; {'A', 'B', '', 2, false}], ...
        [i32('q'); i32('n'); i32('c')], [0 0 0], {'q', [0 0 0]; 'n', [0 1 2]; 'c', [0 1 2]});
    cases{end + 1} = make_case('junction_loop', AB, {'j', '', 'CONNECTIVE'}, ...
        [toA; {'A', 'j', '[x == 1]{i = 0;}', 1, false}; {'j', 'j', '[i < 5]{i = i + 1; s = s + i;}', 1, false}; ...
        {'j', 'B', '', 2, false}], [i32('q'); i32('i'); i32('s')], [0 1], {'q', [0 1]; 'i', [0 5]; 's', [0 15]});
    cases{end + 1} = make_case('default_path', {'A', '', 'entry: e = c;', 'OR'; 'B', '', 'entry: q = 1;', 'OR'}, ...
        {'j', '', 'CONNECTIVE'}, {'', 'j', '', 1, false; 'j', 'B', '[x == 1]{c = 1;}', 1, false; ...
        'j', 'A', '{c = c + 5;}', 2, false}, [i32('q'); i32('c'); i32('e')], [0 0], {'q', [0 0]; 'c', [5 5]; 'e', [5 5]});
    inner = {'P', '', '', 'OR'; 'A', 'P', 'during: m = m + 1;', 'OR'};
    cases{end + 1} = make_case('inner_flow_chart', inner, {'j', 'P', 'CONNECTIVE'}, ...
        {'', 'P', '', 1, false; '', 'A', '', 1, false; 'P', 'j', '{n = n + 1;}', 1, true}, ...
        [i32('n'); i32('m')], zeros(1, 4), {'n', [0 1 2 3]; 'm', [0 1 2 3]});

    % --- hierarchy
    cases{end + 1} = make_case('inner_to_active_child', ...
        {'P', '', '', 'OR'; 'A', 'P', sprintf('entry: o = o*10 + 1;\nexit: o = o*10 + 2;'), 'OR'}, {}, ...
        {'', 'P', '', 1, false; '', 'A', '', 1, false; 'P', 'A', '[x == 1]', 1, true}, i32('o'), [0 0 1 0], {'o', [1 1 121 121]});
    cases{end + 1} = make_case('parallel_substate_to_parent', ...
        {'P', '', '', 'AND'; 'A', 'P', sprintf('entry: o = o*10 + 1;\nexit: o = o*10 + 2;'), 'OR'; ...
        'B', 'P', sprintf('entry: o = o*10 + 3;\nexit: o = o*10 + 4;'), 'OR'}, {}, ...
        {'', 'P', '', 1, false; 'A', 'P', '[x == 1]', 1, false}, i32('o'), [0 0 1 0], {'o', [13 13 134213 134213]});
    cases{end + 1} = make_case('history', ...
        {'P', '', '', 'OR'; 'A', 'P', 'entry: a = 1;', 'OR'; 'B', 'P', 'entry: a = 2;', 'OR'; 'Q', '', 'entry: a = 9;', 'OR'}, ...
        {'h', 'P', 'HISTORY'}, {'', 'P', '', 1, false; '', 'A', '', 1, false; 'A', 'B', '[x == 1]', 1, false; ...
        'P', 'Q', '[x == 2]', 1, false; 'Q', 'P', '[x == 0]', 1, false}, i32('a'), [0 1 2 0], {'a', [1 2 9 2]});

    % --- numbers
    cases{end + 1} = make_case('integer_division', {'A', '', sprintf(['during: p = a/2;\nr = b/2;\n' ...
        'h = a/2.0;']), 'OR'}, {}, toA, [{'a', 'int32', '7'}; {'b', 'int32', '-7'}; i32('p'); i32('r'); {'h', 'double', '0'}], ...
        [0 0], {'p', [0 3]; 'r', [0 -3]; 'h', [0 3.5]});
    cases{end + 1} = make_case('store_real_in_integer', {'A', '', sprintf('during: p = 2.7;\nr = -2.7;'), 'OR'}, {}, toA, ...
        [i32('p'); i32('r')], [0 0], {'p', [0 2]; 'r', [0 -2]});
    cases{end + 1} = make_case('saturation', {'A', '', sprintf('during: p = p + 100;\nr = r - 100;'), 'OR'}, {}, toA, ...
        [{'p', 'int8', '100'}; {'r', 'uint8', '50'}], [0 0], {'p', [100 127]; 'r', [50 0]});
    cases{end + 1} = make_case('unsigned_difference', {'A', '', 'during: p = (a - b) < 0;', 'OR'}, {}, toA, ...
        [{'a', 'uint8', '1'}; {'b', 'uint8', '2'}; i32('p')], [0 0], {'p', [0 1]});
    cases{end + 1} = make_case('functions', {'A', '', sprintf(['during: p = floor(-1.5);\nr = ceil(-1.5);\n' ...
        's = min(3,2) + max(3,2.5);\nw = pow(2,10);']), 'OR'}, {}, toA, ...
        [{'p', 'double', '0'}; {'r', 'double', '0'}; {'s', 'double', '0'}; {'w', 'double', '0'}], ...
        [0 0], {'p', [0 -2]; 'r', [0 -1]; 's', [0 5]; 'w', [0 1024]});

    % --- fixed point: for information (work package 7)
    fx = @(n, t, v) {n, t, v};
    cases{end + 1} = make_case('fixpt_q8', {'A', '', sprintf(['during: s = a + b;\nd = a - b;\n' ...
        'm = a * b;\nq = a / b;']), 'OR'}, {}, toA, [fx('a', 'fixdt(1,16,8)', '3.30078125'); fx('b', 'fixdt(1,16,8)', '-1.69921875'); ...
        fx('s', 'fixdt(1,16,8)', '0'); fx('d', 'fixdt(1,16,8)', '0'); fx('m', 'fixdt(1,16,8)', '0'); fx('q', 'fixdt(1,16,8)', '0')], [0 0], {});
    cases{end + 1} = make_case('fixpt_mixed_scaling', {'A', '', sprintf(['during: s = a + b;\nm = a * b;\n' ...
        'n = b;\nk = a;']), 'OR'}, {}, toA, [fx('a', 'fixdt(1,16,4)', '-5.1875'); fx('b', 'fixdt(1,16,10)', '2.7177734375'); ...
        fx('s', 'fixdt(1,16,6)', '0'); fx('m', 'fixdt(1,32,12)', '0'); fx('n', 'fixdt(1,16,3)', '0'); fx('k', 'int16', '0')], [0 0], {});
    cases{end + 1} = make_case('fixpt_saturation', {'A', '', sprintf('during: s = a + b;\nm = a * b;\nu = d - a;'), 'OR'}, {}, toA, ...
        [fx('a', 'fixdt(1,16,8)', '120.5'); fx('b', 'fixdt(1,16,8)', '100.25'); fx('d', 'fixdt(1,16,8)', '-100'); ...
        fx('s', 'fixdt(1,16,8)', '0'); fx('m', 'fixdt(1,16,8)', '0'); fx('u', 'fixdt(0,16,8)', '0')], [0 0], {});
    cases{end + 1} = make_case('fixpt_compare', {'A', '', sprintf(['during: p = a < b;\nr = a == 1.5;\n' ...
        'w = a > 1;']), 'OR'}, {}, toA, [fx('a', 'fixdt(1,16,4)', '1.5'); fx('b', 'fixdt(1,16,12)', '1.500244140625'); ...
        i32('p'); i32('r'); i32('w')], [0 0], {});
end

% ----------------------------------------------------------------- running
function result = run_case(c, index)
    result = struct('name', c.name, 'status', 'NOT RUN', 'message', '', 'note', '', 'x', c.x);
    result.actual = {};
    result.expected = c.expected;
    mdl = sprintf('adia_ref_%02d', index);
    try
        if bdIsLoaded(mdl)
            close_system(mdl, 0);
        end
        result.note = strjoin(build_model(mdl, c), ' ; ');
        set_param(0, 'CurrentSystem', mdl);
        [~, sim_out] = evalc('sim(mdl, ''ReturnWorkspaceOutputs'', ''on'')');
        same = true;
        for k = 1:size(c.data, 1)
            values = double(squeeze(sim_out.get(['o_' c.data{k, 1}])));
            values = values(:)';
            result.actual(end + 1, :) = {c.data{k, 1}, values};
            hit = [];
            if ~isempty(c.expected)
                hit = find(strcmp(c.expected(:, 1), c.data{k, 1}));
            end
            if ~isempty(hit)
                wanted = c.expected{hit, 2};
                same = same && numel(values) == numel(wanted) && all(abs(values - wanted) < 1e-9);
            end
        end
        if isempty(c.expected)
            result.status = 'INFO';
        elseif same
            result.status = 'SAME';
        else
            result.status = 'DIFFERENT';
        end
    catch err
        result.message = full_message(err);
        for k = 1:numel(err.stack)
            if strcmp(err.stack(k).name, 'build_model') || strcmp(err.stack(k).name, 'run_case')
                result.message = sprintf('%s (line %d)', result.message, err.stack(k).line);
                break
            end
        end
    end
    try
        close_system(mdl, 0);
    catch
    end
end

function text = full_message(err)
    text = err.message;
    for k = 1:numel(err.cause)
        text = [text ' | ' full_message(err.cause{k})]; %#ok<AGROW>
    end
    text = regexprep(text, '<[^>]*>', '');
    text = regexprep(text, '\s+', ' ');
end

function note = set_if_present(object, name, value, note)
    try
        object.(name) = value;
    catch err
        note{end + 1} = sprintf('%s: %s', name, err.message);
    end
end

function note = build_model(mdl, c)
    new_system(mdl);
    load_system('sflib');
    n = numel(c.x);
    set_param(mdl, 'SolverType', 'Fixed-step', 'Solver', 'FixedStepDiscrete', 'FixedStep', '0.01', ...
        'StopTime', num2str((n - 1) * 0.01, 17));
    quiet = {'SFUnexpectedBacktrackingDiag', 'SFTransitionOutsideNaturalParentDiag', 'SFUnusedDataAndEventsDiag', ...
        'SFInvalidInputDataAccessInChartInitDiag', 'SFNoUnconditionalDefaultTransitionDiag', 'SFUnreachableExecutionPathDiag', ...
        'SFTransitionActionBeforeConditionDiag'};
    for k = 1:numel(quiet)
        try
            set_param(mdl, quiet{k}, 'none');
        catch
        end
    end
    add_block('sflib/Chart', [mdl '/Chart']);
    root = sfroot;
    ch = root.find('-isa', 'Stateflow.Chart', 'Path', [mdl '/Chart']);
    note = {};
    note = set_if_present(ch, 'ActionLanguage', 'C', note);
    note = set_if_present(ch, 'ChartUpdate', 'DISCRETE', note);
    note = set_if_present(ch, 'SampleTime', '0.01', note);
    note = set_if_present(ch, 'SaturateOnIntegerOverflow', true, note);
    % The name of the explicit-order option depends on the release.
    names = properties(ch);
    option = names(~cellfun('isempty', regexpi(names, 'user.*order|explicit.*order')));
    if isempty(option)
        option = {}; % newer releases have no such option; the orders are checked below
    end
    for k = 1:numel(option)
        note = set_if_present(ch, option{k}, true, note);
    end

    d = Stateflow.Data(ch);
    d.Name = 'x';
    d.Scope = 'Input';
    d.DataType = 'int32';
    for k = 1:size(c.data, 1)
        d = Stateflow.Data(ch);
        d.Name = c.data{k, 1};
        d.Scope = 'Output';
        d.DataType = c.data{k, 2};
        d.Props.InitialValue = c.data{k, 3};
    end

    nodes = struct();
    place = struct();
    rows = size(c.states, 1);
    for k = 1:rows
        [name, parent, actions, decomposition] = c.states{k, :};
        siblings = find(strcmp(c.states(:, 2), parent));
        rank = find(siblings == k);
        if isempty(parent)
            owner = ch;
            box = [50 + (rank - 1) * 1500, 100, 1300, 800];
        else
            owner = nodes.(parent);
            p = place.(parent);
            w = (p(3) - 80) / numel(siblings);
            box = [p(1) + 60 + (rank - 1) * w, p(2) + 90, w - 40, p(4) - 190];
        end
        s = Stateflow.State(owner);
        s.Position = box;
        if isempty(actions)
            s.LabelString = name;
        else
            s.LabelString = sprintf('%s\n%s', name, actions);
        end
        if strcmp(decomposition, 'AND')
            s.Decomposition = 'PARALLEL_AND';
        end
        nodes.(name) = s;
        place.(name) = box;
    end
    for k = 1:size(c.junctions, 1)
        [name, parent, type] = c.junctions{k, :};
        if isempty(parent)
            owner = ch;
            center = [600 + 500 * k, 1100];
        else
            owner = nodes.(parent);
            p = place.(parent);
            center = [p(1) + p(3) / 2 + 60 * k, p(2) + p(4) - 40];
        end
        j = Stateflow.Junction(owner);
        j.Type = type;
        j.Position.Center = center;
        j.Position.Radius = 10;
        nodes.(name) = j;
        place.(name) = [center - 10, 20, 20];
    end

    lines = {};
    for k = 1:size(c.transitions, 1)
        [src, dst, label, order, inner] = c.transitions{k, :};
        to = place.(dst);
        t = Stateflow.Transition(ch);
        if isempty(src)
            t.Destination = nodes.(dst);
            t.DestinationOClock = 0;
            top = [to(1) + to(3) / 2, to(2)];
            t.SourceEndPoint = top - [0 30];
            t.MidPoint = top - [0 15];
        else
            t.Source = nodes.(src);
            t.Destination = nodes.(dst);
            if inner
                from = place.(src);
                y = to(2) + to(4) / 2;
                t.SourceOClock = 9;
                t.DestinationOClock = 9;
                t.MidPoint = [(from(1) + to(1)) / 2, y];
            elseif strcmp(src, dst)
                t.SourceOClock = 1;
                t.DestinationOClock = 2;
                t.MidPoint = [to(1) + to(3) + 60, to(2) - 40]; % outside the state: an external self-transition
            end
        end
        if ~isempty(label)
            t.LabelString = label;
        end
        lines(end + 1, :) = {t, order}; %#ok<AGROW>
    end
    for wanted = 1:4
        for k = 1:size(lines, 1)
            if lines{k, 2} == wanted && lines{k, 1}.ExecutionOrder ~= wanted
                note = set_if_present(lines{k, 1}, 'ExecutionOrder', wanted, note);
            end
        end
    end
    for k = 1:size(lines, 1)
        if lines{k, 1}.ExecutionOrder ~= lines{k, 2}
            note{end + 1} = sprintf('transition %d has order %d, wanted %d', k, lines{k, 1}.ExecutionOrder, lines{k, 2}); %#ok<AGROW>
        end
    end
    for k = 1:rows
        parent = c.states{k, 2};
        if ~isempty(parent) && strcmp(nodes.(parent).Decomposition, 'PARALLEL_AND')
            siblings = find(strcmp(c.states(:, 2), parent));
            wanted = find(siblings == k);
            if nodes.(c.states{k, 1}).ExecutionOrder ~= wanted
                note = set_if_present(nodes.(c.states{k, 1}), 'ExecutionOrder', wanted, note);
            end
            if nodes.(c.states{k, 1}).ExecutionOrder ~= wanted
                note{end + 1} = sprintf('state %s does not have order %d', c.states{k, 1}, wanted); %#ok<AGROW>
            end
        end
    end

    in = timeseries(int32(c.x(:)), (0:n - 1)' * 0.01);
    assignin('base', 'adia_ref_x', in);
    add_block('simulink/Sources/From Workspace', [mdl '/X'], 'VariableName', 'adia_ref_x', ...
        'SampleTime', '0.01', 'Interpolate', 'off', 'OutputAfterFinalValue', 'Holding final value');
    add_line(mdl, 'X/1', 'Chart/1');
    for k = 1:size(c.data, 1)
        block = sprintf('Out%d', k);
        add_block('simulink/Sinks/To Workspace', [mdl '/' block], ...
            'VariableName', ['o_' c.data{k, 1}], 'SaveFormat', 'Array', 'MaxDataPoints', 'inf');
        add_line(mdl, sprintf('Chart/%d', k), [block '/1']);
    end
end

% ----------------------------------------------------------------- results
function print_values(fid, c)
    fprintf(fid, '  x = %s\n', mat2str(c.x));
    for r = 1:size(c.actual, 1)
        fprintf(fid, '  %s = %s', c.actual{r, 1}, mat2str(c.actual{r, 2}, 15));
        if ~isempty(c.expected)
            hit = find(strcmp(c.expected(:, 1), c.actual{r, 1}));
            if ~isempty(hit)
                fprintf(fid, '   ADIA %s', mat2str(c.expected{hit, 2}, 15));
            end
        end
        fprintf(fid, '\n');
    end
end

function save_results(out)
    fid = fopen('adia_stateflow_results.txt', 'w');
    fprintf(fid, 'MATLAB %s\nSimulink %d Stateflow %d FixedPoint %d\n', out.release, out.simulink, out.stateflow, out.fixedpoint);
    for k = 1:numel(out.cases)
        c = out.cases{k};
        fprintf(fid, '\n[%s] %s\n', c.name, c.status);
        print_values(fid, c);
        if ~isempty(c.message)
            fprintf(fid, '  message: %s\n', c.message);
        end
        if ~isempty(c.note)
            fprintf(fid, '  note: %s\n', c.note);
        end
    end
    fclose(fid);
    try
        fid = fopen('adia_stateflow_results.json', 'w');
        fprintf(fid, '%s', jsonencode(out));
        fclose(fid);
    catch
    end
end
